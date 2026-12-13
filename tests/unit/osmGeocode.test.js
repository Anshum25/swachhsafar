// The device's own OpenStreetMap lookup (Nominatim, then Photon), the fallback while Google Maps is off.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetOsmGeocode, photonAddress, reverseGeocodeOnDevice } from '../../src/services/osmGeocode.js';

const FIX = { latitude: 23.2599, longitude: 77.4126 };
const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

describe('reverseGeocodeOnDevice', () => {
  let fetchMock;
  beforeEach(() => {
    _resetOsmGeocode();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('asks Nominatim with format=json, zoom=16 and addressdetails=1', async () => {
    fetchMock.mockResolvedValueOnce(json({ display_name: 'Ibrahimpura, Bhopal, Madhya Pradesh, 462001, India' }));
    expect(await reverseGeocodeOnDevice(FIX)).toBe('Ibrahimpura, Bhopal, Madhya Pradesh, 462001, India');
    const url = new URL(fetchMock.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe('https://nominatim.openstreetmap.org/reverse');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      format: 'json', lat: '23.2599', lon: '77.4126', zoom: '16', addressdetails: '1',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to Photon when Nominatim fails, and leaves Nominatim alone for a while after', async () => {
    fetchMock
      .mockResolvedValueOnce(json({}, 503))
      .mockResolvedValueOnce(json({ features: [{ properties: { name: 'Bhopal Junction', city: 'Bhopal', country: 'India' } }] }))
      .mockResolvedValueOnce(json({ features: [{ properties: { name: 'Habibganj', city: 'Bhopal' } }] }));
    expect(await reverseGeocodeOnDevice(FIX)).toBe('Bhopal Junction, Bhopal, India');
    expect(new URL(fetchMock.mock.calls[1][0]).host).toBe('photon.komoot.io');
    expect(await reverseGeocodeOnDevice({ latitude: 23.23, longitude: 77.43 })).toBe('Habibganj, Bhopal');
    expect(new URL(fetchMock.mock.calls[2][0]).host).toBe('photon.komoot.io'); // Nominatim not asked again
  });

  it('goes straight to Photon within a second of the last Nominatim request', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ display_name: 'A' }))
      .mockResolvedValueOnce(json({ features: [{ properties: { name: 'B' } }] }));
    expect(await reverseGeocodeOnDevice(FIX)).toBe('A');
    expect(await reverseGeocodeOnDevice({ latitude: 1, longitude: 2 })).toBe('B');
    expect(new URL(fetchMock.mock.calls[1][0]).host).toBe('photon.komoot.io');
  });

  it('takes "nothing here" from Nominatim as the answer, and null when both are down', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: 'Unable to geocode' }));
    expect(await reverseGeocodeOnDevice({ latitude: 0, longitude: 0 })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    _resetOsmGeocode();
    fetchMock.mockRejectedValue(new TypeError('network'));
    expect(await reverseGeocodeOnDevice(FIX)).toBeNull();
  });

  it('asks nothing without a fix', async () => {
    expect(await reverseGeocodeOnDevice({})).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('photonAddress', () => {
  it('joins the parts most specific first, without repeats', () => {
    expect(photonAddress({ name: 'Bhopal Junction', housenumber: '1', street: 'Hamidia Road', district: 'Bhopal',
      city: 'Bhopal', state: 'Madhya Pradesh', postcode: '462001', country: 'India' }))
      .toBe('Bhopal Junction, 1 Hamidia Road, Bhopal, Madhya Pradesh, 462001, India');
    expect(photonAddress({})).toBeNull();
  });
});
