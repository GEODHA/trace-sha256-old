import 'leaflet/dist/leaflet.css';
import { getDownloadURL, ref } from 'firebase/storage';
import L from 'leaflet';
import { useEffect, useRef } from 'react';
import { errorMessage, storage, useLoad } from './lib';

export const Wait = ({ error }: { error?: unknown }) => <p className={error ? 'error' : 'muted'}>{error ? errorMessage(error) : 'Loading…'}</p>;

export const Err = ({ children }: { children?: string }) => (children ? <p className="error">{children}</p> : null);

export function Photo({ path }: { path: string }) {
  const { data } = useLoad(() => getDownloadURL(ref(storage, path)), [path]);
  return (
    <a href={data} target="_blank" rel="noopener noreferrer">
      <img className="photo" src={data} alt="Blackspot" />
    </a>
  );
}

/** Marker colours must be literal values because Leaflet draws SVG attributes. */
export const MAP_COLORS = { blackspot: '#C93333', available: '#16864F', locked: '#C27C0E', vacant: '#788577' };

export interface MapPoint {
  lat: number;
  lng: number;
  color: string;
  popup: string;
}

/** OpenStreetMap with coloured circle markers, centred on Bengaluru until there are points. */
export function MapView({ points }: { points: MapPoint[] }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<{ map: L.Map; layer: L.LayerGroup }>(null);

  useEffect(() => {
    const m = L.map(el.current!, { scrollWheelZoom: false }).setView([12.9716, 77.5946], 11);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(m);
    map.current = { map: m, layer: L.layerGroup().addTo(m) };
    return () => void m.remove();
  }, []);

  useEffect(() => {
    const { map: m, layer } = map.current!;
    layer.clearLayers();
    for (const p of points) {
      L.circleMarker([p.lat, p.lng], { radius: 7, color: '#fff', weight: 2, fillColor: p.color, fillOpacity: 0.95 })
        .bindPopup(p.popup.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/\n/g, '<br>'))
        .addTo(layer);
    }
    if (points.length) m.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lng])), { padding: [28, 28], maxZoom: 16 });
  }, [points]);

  return <div ref={el} className="map" />;
}
