// Точка «я» на карте: мигающий кружок и круг погрешности вокруг него.
//
// Одна и та же точка нужна трём картам — навигатору на мониторе, карте пунктов
// в телефоне и будущему экрану ведения по маршруту, — поэтому она живёт
// отдельно от любой из них и умеет только одно: держать себя на карте.
//
// Круг погрешности — источник GeoJSON с радиусом в метрах (см.
// `me-position.ts`), а не `circle-radius` в точках экрана: иначе он врал бы
// на каждом масштабе. Сама точка — DOM-значок: мигание делает CSS, и
// отрисовщику карты на каждый кадр ничего не достаётся.

import maplibregl from "maplibre-gl";
import { accuracyCircle, movedEnough, type MeFix } from "@/lib/navigator/me-position";

const SOURCE_ID = "poolwatt-me";
const FILL_ID = "poolwatt-me-accuracy";
const LINE_ID = "poolwatt-me-accuracy-edge";

export interface MeLayer {
  /** Поставить точку в засечку; null — убрать её с карты. */
  update(fix: MeFix | null): void;
  /** Снять с карты всё своё. Вызывается при размонтировании экрана. */
  remove(): void;
}

function markerElement(): HTMLElement {
  const root = document.createElement("div");
  root.className = "me-dot";
  root.dataset.testid = "me-dot";
  root.setAttribute("aria-hidden", "true");
  const pulse = document.createElement("span");
  pulse.className = "me-dot__pulse";
  const core = document.createElement("span");
  core.className = "me-dot__core";
  root.append(pulse, core);
  return root;
}

export function createMeLayer(map: maplibregl.Map): MeLayer {
  let fix: MeFix | null = null;
  let marker: maplibregl.Marker | null = null;
  let removed = false;

  function paintCircle() {
    if (removed || !fix) return;
    // Смена подложки («Map» → «Satellite» в навигаторе) сносит чужие слои
    // вместе со стилем, поэтому источник каждый раз проверяется заново.
    if (!map.isStyleLoaded()) return;
    const data = accuracyCircle(fix);
    const source = map.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    if (source) {
      source.setData(data);
      return;
    }
    map.addSource(SOURCE_ID, { type: "geojson", data });
    map.addLayer({
      id: FILL_ID,
      type: "fill",
      source: SOURCE_ID,
      paint: { "fill-color": "#38bdf8", "fill-opacity": 0.14 },
    });
    map.addLayer({
      id: LINE_ID,
      type: "line",
      source: SOURCE_ID,
      paint: { "line-color": "#38bdf8", "line-width": 1.5, "line-opacity": 0.55 },
    });
  }

  function clearCircle() {
    if (!map.getSource(SOURCE_ID)) return;
    for (const id of [LINE_ID, FILL_ID]) {
      if (map.getLayer(id)) map.removeLayer(id);
    }
    map.removeSource(SOURCE_ID);
  }

  const onStyleData = () => paintCircle();
  map.on("styledata", onStyleData);

  return {
    update(next: MeFix | null) {
      if (removed) return;
      if (!next) {
        fix = null;
        marker?.remove();
        marker = null;
        clearCircle();
        return;
      }
      const first = fix == null;
      if (!first && !movedEnough(fix, next)) return;
      fix = next;

      if (!marker) {
        marker = new maplibregl.Marker({ element: markerElement(), anchor: "center" })
          .setLngLat([next.lng, next.lat])
          .addTo(map);
      } else {
        marker.setLngLat([next.lng, next.lat]);
      }
      paintCircle();
    },
    remove() {
      removed = true;
      map.off("styledata", onStyleData);
      marker?.remove();
      marker = null;
      // Карту могли уже снести вместе с экраном — тогда слоёв нет и так.
      try {
        clearCircle();
      } catch {
        /* стиль уже уехал вместе с картой */
      }
      fix = null;
    },
  };
}
