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


def test_google_is_off_and_openstreetmap_answers_with_photon_behind_it(monkeypatch):
    from app.config import get_settings
    from app.providers import external

    def provider(**env):
        for k in ("GEOCODE_PROVIDER", "GEOCODE_API_KEY"):
            monkeypatch.delenv(k, raising=False)
        for k, v in env.items():
            monkeypatch.setenv(k, v)
        get_settings.cache_clear()
        return external.get_geocode_provider()

    def chain(p):
        return [type(x).__name__ for x in p._providers]

    try:
        assert chain(provider(GEOCODE_PROVIDER="auto")) == ["NominatimGeocoder", "PhotonGeocoder"]
        # Google is switched off (billing): a key, or GEOCODE_PROVIDER=google, no longer reaches it.
        assert chain(provider(GEOCODE_PROVIDER="auto", GEOCODE_API_KEY="k")) == ["NominatimGeocoder", "PhotonGeocoder"]
        assert chain(provider(GEOCODE_PROVIDER="google", GEOCODE_API_KEY="k")) == ["NominatimGeocoder", "PhotonGeocoder"]
        assert chain(provider(GEOCODE_PROVIDER="osm")) == ["NominatimGeocoder", "PhotonGeocoder"]
        assert type(provider(GEOCODE_PROVIDER="nominatim")).__name__ == "NominatimGeocoder"
        assert type(provider(GEOCODE_PROVIDER="photon")).__name__ == "PhotonGeocoder"
        assert type(provider(GEOCODE_PROVIDER="disabled", GEOCODE_API_KEY="k")).__name__ == "DisabledGeocoder"
    finally:
        monkeypatch.setenv("GEOCODE_PROVIDER", "disabled")
        monkeypatch.delenv("GEOCODE_API_KEY", raising=False)
        get_settings.cache_clear()


def test_fallback_asks_photon_only_when_nominatim_is_unavailable():
    from app.providers.external import FallbackGeocoder

    class Fake:
        def __init__(self, answer):
            self.answer, self.calls = answer, 0

        def reverse(self, lat, lon):
            self.calls += 1
            if isinstance(self.answer, Exception):
                raise self.answer
            return self.answer

    first, second = Fake(ProviderUnavailable("busy")), Fake("Platform 2, Bhopal")
    assert FallbackGeocoder(first, second).reverse(1.0, 2.0) == "Platform 2, Bhopal"
    # "Nothing here" is an answer: the fallback is not asked.
    first, second = Fake(None), Fake("never")
    assert FallbackGeocoder(first, second).reverse(1.0, 2.0) is None and second.calls == 0
    # Both down: unavailable, so the endpoint answers "unavailable" and fill-places stops for this run.
    import pytest
    with pytest.raises(ProviderUnavailable):
        FallbackGeocoder(Fake(ProviderUnavailable("a")), Fake(ProviderUnavailable("b"))).reverse(1.0, 2.0)


def test_photon_reads_the_address_and_reports_outages(monkeypatch):
    import httpx
    import pytest

    from app.providers import external

    sent, answers = [], []

    def fake_get(url, **kw):
        sent.append((url, kw))
        status, body = answers.pop(0)
        return httpx.Response(status, json=body)

    monkeypatch.setattr(external.httpx, "get", fake_get)
    monkeypatch.setattr(external.PhotonGeocoder, "_down_until", 0.0)
    photon = external.PhotonGeocoder("https://photon.test/reverse", "SwachhSafar/2.0", "en", 15)
    answers[:] = [
        (200, {"features": [{"properties": {"name": "Bhopal Junction", "street": "Hamidia Road", "city": "Bhopal",
                                            "district": "Bhopal", "state": "Madhya Pradesh", "postcode": "462001",
                                            "country": "India"}}]}),
        (200, {"features": []}),
        (503, {}),
    ]
    assert photon.reverse(23.26, 77.41) == "Bhopal Junction, Hamidia Road, Bhopal, Madhya Pradesh, 462001, India"
    url, kw = sent[0]
    assert url == "https://photon.test/reverse" and kw["params"]["lat"] == "23.26" and kw["params"]["lon"] == "77.41"
    assert kw["headers"]["User-Agent"] == "SwachhSafar/2.0" and kw["timeout"] <= 5.0
    assert photon.reverse(0.0, 0.0) is None
    with pytest.raises(external.ProviderUnavailable):
        photon.reverse(23.0, 72.6)  # HTTP 503
    with pytest.raises(external.ProviderUnavailable, match="paused"):
        photon.reverse(23.0, 72.6)  # left alone for a minute after the failure
    assert len(sent) == 3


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
    assert sent[0]["headers"]["User-Agent"] == "SwachhSafar/2.0"
    # The agreed request: format=json, zoom=16 (street level), addressdetails=1.
    assert sent[0]["params"]["format"] == "json" and sent[0]["params"]["zoom"] == 16
    assert sent[0]["params"]["addressdetails"] == 1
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
