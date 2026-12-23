import { useEffect, useRef, useState } from 'react';
import { loadGoogleMaps } from '../lib/maps';

export interface MapMarker {
  id: string;
  lat: number;
  lng: number;
  title: string;
  kind: 'home' | 'external';
  url?: string | null;
}

/**
 * Google Maps JavaScript API map. Only real coordinates are plotted: the user's saved address (if it has
 * coordinates) and Google Places results. Twiggy catalogue restaurants have no coordinates in the source
 * data, so they are never placed on the map.
 */
export default function MapView({ markers, className = '' }: { markers: MapMarker[]; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const markerRefs = useRef<any[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void loadGoogleMaps().then((g) => {
      if (cancelled) return;
      if (!g || !ref.current) return setFailed(true);
      if (!mapRef.current) mapRef.current = new g.maps.Map(ref.current, { center: { lat: 20.59, lng: 78.96 }, zoom: 5, mapTypeControl: false, streetViewControl: false, fullscreenControl: false });
      markerRefs.current.forEach((m) => m.setMap(null));
      const bounds = new g.maps.LatLngBounds();
      const info = new g.maps.InfoWindow();
      markerRefs.current = markers.map((m) => {
        const mk = new g.maps.Marker({
          position: { lat: m.lat, lng: m.lng },
          map: mapRef.current,
          title: m.title,
          label: m.kind === 'home' ? { text: '⌂', color: '#fff', fontWeight: '700' } : undefined,
          icon: m.kind === 'external' ? { path: g.maps.SymbolPath.CIRCLE, scale: 7, fillColor: '#64748b', fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2 } : undefined,
        });
        mk.addListener('click', () => {
          const div = document.createElement('div');
          div.style.fontSize = '13px';
          div.textContent = m.kind === 'home' ? `Your delivery address — ${m.title}` : `${m.title} (Google Maps · not orderable on Twiggy)`;
          info.setContent(div);
          info.open({ map: mapRef.current, anchor: mk });
        });
        bounds.extend({ lat: m.lat, lng: m.lng });
        return mk;
      });
      if (markers.length === 1) {
        mapRef.current.setCenter({ lat: markers[0].lat, lng: markers[0].lng });
        mapRef.current.setZoom(13);
      } else if (markers.length > 1) mapRef.current.fitBounds(bounds, 40);
    });
    return () => {
      cancelled = true;
    };
  }, [markers]);

  if (failed) return <div className={`grid place-items-center rounded-2xl bg-stone-100 text-sm text-stone-500 ${className}`}>Map unavailable — check the Google Maps key.</div>;
  return <div ref={ref} className={`rounded-2xl bg-stone-100 ${className}`} aria-label="Map" role="region" />;
}
