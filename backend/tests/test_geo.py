"""Reverse geocoding: an address for the photo stamp, never a reason a record cannot be saved."""

from app.api.v1 import geo
from app.providers.external import ProviderUnavailable, get_geocode_provider
from app.main import app

API = "/api/v1"


class FakeGeocoder:
    enabled = True

    def __init__(self, address="Platform 1, Bhopal Junction, Madhya Pradesh 462001, India"):
        self.address, self.calls, self.fails = address, [], False

    def reverse(self, lat, lon):
        self.calls.append((lat, lon))
        if self.fails:
            raise ProviderUnavailable("down")
        return self.address


def use(provider):
    app.dependency_overrides[get_geocode_provider] = lambda: provider
    geo._cache.clear()
    return provider


def test_address_is_returned_and_then_served_from_cache(client, world):
    fake = use(FakeGeocoder())
    r = client.get(f"{API}/geo/reverse", params={"lat": 23.2599, "lon": 77.4126}, headers=world.h("sup"))
    assert r.status_code == 200 and r.json() == {"address": fake.address, "source": "lookup"}
    # A second capture a few metres away is the same rounded point: one lookup, not two.
    again = client.get(f"{API}/geo/reverse", params={"lat": 23.25991, "lon": 77.41262}, headers=world.h("sup"))
    assert again.json()["source"] == "cache" and again.json()["address"] == fake.address
    assert len(fake.calls) == 1
    app.dependency_overrides.pop(get_geocode_provider)


def test_a_provider_that_is_down_or_off_costs_nothing(client, world):
    fake = use(FakeGeocoder())
    fake.fails = True
    r = client.get(f"{API}/geo/reverse", params={"lat": 19.0, "lon": 72.8}, headers=world.h("sup"))
    assert r.status_code == 200 and r.json() == {"address": None, "source": "unavailable"}

    class Off:
        enabled = False

        def reverse(self, lat, lon):
            raise AssertionError("must not be called")

    use(Off())
    r = client.get(f"{API}/geo/reverse", params={"lat": 19.0, "lon": 72.8}, headers=world.h("sup"))
    assert r.json() == {"address": None, "source": "disabled"}
    app.dependency_overrides.pop(get_geocode_provider)


def test_rejects_nonsense_coordinates_and_anonymous_callers(client, world):
    use(FakeGeocoder())
    assert client.get(f"{API}/geo/reverse", params={"lat": 99, "lon": 0}, headers=world.h("sup")).status_code == 422
    assert client.get(f"{API}/geo/reverse", params={"lat": 0, "lon": 999}, headers=world.h("sup")).status_code == 422
    assert client.get(f"{API}/geo/reverse", params={"lat": 19.0, "lon": 72.8}).status_code == 401
    app.dependency_overrides.pop(get_geocode_provider)


def test_auto_picks_google_with_a_key_and_openstreetmap_without(monkeypatch):
    from app.config import get_settings
    from app.providers import external

    def provider(**env):
        for k in ("GEOCODE_PROVIDER", "GEOCODE_API_KEY"):
            monkeypatch.delenv(k, raising=False)
        for k, v in env.items():
            monkeypatch.setenv(k, v)
        get_settings.cache_clear()
        return type(external.get_geocode_provider()).__name__

    try:
        assert provider(GEOCODE_PROVIDER="auto") == "NominatimGeocoder"
        assert provider(GEOCODE_PROVIDER="auto", GEOCODE_API_KEY="k") == "GoogleGeocoder"
        assert provider(GEOCODE_PROVIDER="osm", GEOCODE_API_KEY="k") == "NominatimGeocoder"
        assert provider(GEOCODE_PROVIDER="disabled", GEOCODE_API_KEY="k") == "DisabledGeocoder"
    finally:
        monkeypatch.setenv("GEOCODE_PROVIDER", "disabled")
        monkeypatch.delenv("GEOCODE_API_KEY", raising=False)
        get_settings.cache_clear()


def test_openstreetmap_names_itself_reads_the_address_and_reports_outages(monkeypatch):
    import time

    import httpx
    import pytest

    from app.providers import external

    sent, answers = [], []

    def fake_get(url, **kw):
        sent.append(kw)
        status, body = answers.pop(0)
        return httpx.Response(status, json=body)

    def fresh():  # as if the last request were long ago and nothing had failed
        monkeypatch.setattr(external.NominatimGeocoder, "_last", 0.0)
        monkeypatch.setattr(external.NominatimGeocoder, "_down_until", 0.0)

    monkeypatch.setattr(external.httpx, "get", fake_get)
    osm = external.NominatimGeocoder("https://osm.test/reverse", "SwachhSafar/2.0", "en", 15)
    answers[:] = [(200, {"display_name": "Ahmedabad Junction, Kalupur, Ahmedabad, Gujarat, India"}),
                  (200, {"error": "Unable to geocode"}), (429, {})]
    fresh()
    assert osm.reverse(23.0265, 72.6008).startswith("Ahmedabad Junction")
    assert sent[0]["headers"]["User-Agent"] == "SwachhSafar/2.0" and sent[0]["params"]["format"] == "jsonv2"
    assert sent[0]["timeout"] <= 5.0  # never holds a worker for long
    # Inside the one-second gap: answered at once, without a request and without waiting.
    started = time.monotonic()
    with pytest.raises(external.ProviderUnavailable, match="busy"):
        osm.reverse(23.0, 72.6)
    assert time.monotonic() - started < 0.2 and len(sent) == 1
    fresh()
    assert osm.reverse(0.0, 0.0) is None
    fresh()
    with pytest.raises(external.ProviderUnavailable):
        osm.reverse(23.0, 72.6)  # HTTP 429
    monkeypatch.setattr(external.NominatimGeocoder, "_last", 0.0)
    with pytest.raises(external.ProviderUnavailable, match="paused"):
        osm.reverse(23.0, 72.6)  # left alone for a minute after the failure
    assert len(sent) == 3
    # fill-places waits its turn instead of giving up.
    fresh()
    answers[:] = [(200, {"display_name": "A"}), (200, {"display_name": "B"})]
    assert (osm.reverse_waiting(1.0, 1.0), osm.reverse_waiting(2.0, 2.0)) == ("A", "B")
