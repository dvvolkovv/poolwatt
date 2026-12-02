"use client";

// §28 — где станция стоит, прямо в её карточке.
//
// Владелец 2026-12-02: «если мы нажимаем, то … увидеть полноценную карту, где
// будет вся информация о предоставляемой услуге … кнопочка, чтобы можно было
// видеть информацию на карте, как доехать до этой заправки».
//
// Карточка до этого показывала только адрес словами, и чтобы понять, во дворе
// станция или за углом, приходилось уходить на карту и искать её там заново.
// Здесь один пин и ничего больше: фильтры, кластеры и чужие станции — дело
// карты, а дело карточки — ответить «вот это место».
//
// Стиль тот же Carto dark-matter, что на карте и в навигаторе, чтобы три
// экрана выглядели одной системой.

import { useEffect, useRef } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

const STYLE = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";

export function StationMap({
  lat,
  lng,
  label,
}: {
  lat: number;
  lng: number;
  /** Доступное имя карты: без него это немой квадрат для читалки экрана. */
  label: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: STYLE,
      center: [lng, lat],
      zoom: 15,
      attributionControl: { compact: true },
      // Карточку листают пальцем вертикально: карта, перехватывающая это
      // движение, превращает прокрутку в перетаскивание. Двигать её можно
      // двумя пальцами и кнопками масштаба.
      dragPan: false,
      touchZoomRotate: true,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    mapRef.current = map;

    const pin = document.createElement("div");
    pin.setAttribute("data-testid", "station-map-pin");
    pin.className =
      "h-4 w-4 rounded-full border-2 border-[color:var(--color-accent)] bg-[color:var(--color-accent)]/40";
    new maplibregl.Marker({ element: pin }).setLngLat([lng, lat]).addTo(map);

    return () => {
      map.remove();
      mapRef.current = null;
    };
    // Карточка одна и станция одна: карта поднимается один раз.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={label}
      data-testid="station-map"
      className="mt-3 h-48 w-full overflow-hidden rounded-2xl border border-hairline"
    />
  );
}
