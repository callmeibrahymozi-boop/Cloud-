import React, { useEffect, useState } from 'react';
import {
  Map,
  AdvancedMarker,
  Pin,
  InfoWindow,
  Circle,
  useMap,
  useAdvancedMarkerRef,
} from '@vis.gl/react-google-maps';
import { MapsProviderWrapper } from './MapsProviderWrapper';
import { formatDistanceMeters } from '../../utils/geoUtils';

export interface LocationMapPin {
  id: string;
  label: string;
  sublabel?: string;
  latitude: number;
  longitude: number;
  accuracy_meters?: number | null;
  distance_meters?: number | null;
  within_geofence: boolean;
  is_late?: boolean;
  checked_in_at?: string | null;
  detected_address?: string;
}

interface LocationAttendanceMapProps {
  venueCenter: { lat: number; lng: number };
  venueName: string;
  venueAddress?: string;
  radiusMeters: number;
  pins?: LocationMapPin[];
  interactiveVenuePick?: boolean;
  onPickVenueLocation?: (coords: { lat: number; lng: number }) => void;
  focusTarget?: { lat: number; lng: number; zoom?: number } | null;
  heightClassName?: string;
  interactiveHint?: string;
}

const MapViewportController: React.FC<{
  focusTarget?: { lat: number; lng: number; zoom?: number } | null;
  venueCenter: { lat: number; lng: number };
}> = ({ focusTarget, venueCenter }) => {
  const map = useMap();

  useEffect(() => {
    if (!map) return;
    if (focusTarget) {
      map.panTo({ lat: focusTarget.lat, lng: focusTarget.lng });
      if (focusTarget.zoom) {
        map.setZoom(focusTarget.zoom);
      }
    } else {
      map.panTo({ lat: venueCenter.lat, lng: venueCenter.lng });
    }
  }, [map, focusTarget?.lat, focusTarget?.lng, focusTarget?.zoom, venueCenter.lat, venueCenter.lng]);

  return null;
};

const VenueMarkerWithInfo: React.FC<{
  position: { lat: number; lng: number };
  venueName: string;
  venueAddress?: string;
  radiusMeters: number;
}> = ({ position, venueName, venueAddress, radiusMeters }) => {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const [open, setOpen] = useState(false);

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={position}
        title={`Lecture Venue: ${venueName}`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <Pin
          background="#064e3b"
          borderColor="#022c22"
          glyphColor="#ecfdf5"
          glyphText="H"
          scale={1.15}
        />
      </AdvancedMarker>
      {open && marker && (
        <InfoWindow anchor={marker} maxWidth={250} onCloseClick={() => setOpen(false)}>
          <div className="p-1 text-xs space-y-1 text-slate-800">
            <p className="font-bold text-emerald-950">{venueName || 'Lecture Venue'}</p>
            {venueAddress && <p className="text-[11px] text-slate-600">{venueAddress}</p>}
            <p className="text-[11px] font-medium text-emerald-800">
              Geofence Radius: {radiusMeters} m
            </p>
            <p className="font-mono text-[10px] text-slate-500">
              {position.lat.toFixed(5)}, {position.lng.toFixed(5)}
            </p>
          </div>
        </InfoWindow>
      )}
    </>
  );
};

const StudentPinMarker: React.FC<{
  pin: LocationMapPin;
  isSelected: boolean;
  onSelect: () => void;
  onClose: () => void;
}> = ({ pin, isSelected, onSelect, onClose }) => {
  const [markerRef, marker] = useAdvancedMarkerRef();

  const background = !pin.within_geofence
    ? '#e11d48'
    : pin.is_late
    ? '#d97706'
    : '#059669';
  const borderColor = !pin.within_geofence
    ? '#9f1239'
    : pin.is_late
    ? '#92400e'
    : '#065f46';

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: pin.latitude, lng: pin.longitude }}
        title={`${pin.label} (${formatDistanceMeters(pin.distance_meters)})`}
        onClick={onSelect}
      >
        <Pin
          background={background}
          borderColor={borderColor}
          glyphColor="#ffffff"
          glyphText={pin.within_geofence ? '✓' : '!'}
          scale={0.95}
        />
      </AdvancedMarker>
      {isSelected && marker && (
        <InfoWindow anchor={marker} maxWidth={260} onCloseClick={onClose}>
          <div className="p-1 text-xs space-y-1 text-slate-800">
            <p className="font-bold text-slate-900">{pin.label}</p>
            {pin.sublabel && <p className="font-mono text-[11px] text-slate-500">{pin.sublabel}</p>}
            <p
              className={`text-[11px] font-semibold ${
                pin.within_geofence ? 'text-emerald-700' : 'text-rose-700'
              }`}
            >
              {pin.within_geofence ? 'Inside Geofence' : 'Outside Geofence'} ·{' '}
              {formatDistanceMeters(pin.distance_meters)} away
            </p>
            {pin.accuracy_meters !== null && pin.accuracy_meters !== undefined && (
              <p className="text-[11px] text-slate-500">GPS Accuracy: ±{pin.accuracy_meters} m</p>
            )}
            {pin.detected_address && (
              <p className="text-[11px] text-slate-600 line-clamp-2">{pin.detected_address}</p>
            )}
          </div>
        </InfoWindow>
      )}
    </>
  );
};

export const LocationAttendanceMap: React.FC<LocationAttendanceMapProps> = ({
  venueCenter,
  venueName,
  venueAddress,
  radiusMeters,
  pins = [],
  interactiveVenuePick = false,
  onPickVenueLocation,
  focusTarget,
  heightClassName = 'h-[360px]',
  interactiveHint = 'Click anywhere on the Kaduna Polytechnic map to pin coordinates',
}) => {
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);

  return (
    <MapsProviderWrapper>
      <div className={`w-full ${heightClassName} rounded-xl overflow-hidden border border-slate-200 bg-slate-100 relative`}>
        <Map
          mapId="DEMO_MAP_ID"
          internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
          defaultCenter={venueCenter}
          defaultZoom={16}
          gestureHandling="greedy"
          streetViewControl={false}
          mapTypeControl={true}
          fullscreenControl={true}
          onClick={(ev) => {
            if (interactiveVenuePick && onPickVenueLocation && ev.detail?.latLng) {
              onPickVenueLocation({
                lat: ev.detail.latLng.lat,
                lng: ev.detail.latLng.lng,
              });
            }
          }}
        >
          <MapViewportController focusTarget={focusTarget} venueCenter={venueCenter} />

          <Circle
            center={venueCenter}
            radius={radiusMeters}
            clickable={!interactiveVenuePick}
            strokeColor="#065f46"
            strokeOpacity={0.9}
            strokeWeight={2}
            fillColor="#10b981"
            fillOpacity={0.14}
          />

          <VenueMarkerWithInfo
            position={venueCenter}
            venueName={venueName}
            venueAddress={venueAddress}
            radiusMeters={radiusMeters}
          />

          {pins.map((pin) => (
            <StudentPinMarker
              key={pin.id}
              pin={pin}
              isSelected={selectedPinId === pin.id}
              onSelect={() => setSelectedPinId(pin.id)}
              onClose={() => setSelectedPinId(null)}
            />
          ))}
        </Map>

        {interactiveVenuePick && (
          <div className="pointer-events-none absolute bottom-3 left-3 right-3 sm:right-auto rounded-lg bg-white/95 backdrop-blur-xs px-3 py-1.5 text-[11px] font-semibold text-emerald-950 border border-emerald-200 shadow-xs">
            {interactiveHint}
          </div>
        )}
      </div>
    </MapsProviderWrapper>
  );
};
