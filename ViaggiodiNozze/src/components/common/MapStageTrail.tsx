import { Polyline } from 'react-leaflet';
import type { LatLngTuple, LeafletEvent, Polyline as LeafletPolyline } from 'leaflet';
import './MapStageTrail.css';

export type StageTrailPoints = [LatLngTuple, LatLngTuple];

const inkEvents = {
  add(event: LeafletEvent) {
    // Leaflet creates the SVG element when it adds the layer, not at React render time.
    const path = (event.target as LeafletPolyline).getElement();
    path?.setAttribute('pathLength', '1');
    path?.classList.add('hounigo-stage-trail-ink');
  },
};

/** A single short draw over a dotted, non-interactive connection. */
export default function MapStageTrail({ points }: { points: StageTrailPoints }) {
  return (
    <>
      <Polyline positions={points} pathOptions={{
        className: 'hounigo-stage-trail-guide', color: '#b63e33', opacity: 0.9,
        weight: 3, dashArray: '2 7', lineCap: 'round', interactive: false,
      }} />
      <Polyline eventHandlers={inkEvents} positions={points} pathOptions={{
        color: '#ff6b5f', opacity: 1, weight: 4, lineCap: 'round', interactive: false,
      }} />
    </>
  );
}
