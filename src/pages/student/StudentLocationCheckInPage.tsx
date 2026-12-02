import React, { useState, useEffect, useCallback } from 'react';
import { api } from '../../api';
import { LocationAttendanceSession } from '../../types';
import { Badge } from '../../components/common/Badge';
import { LocationAttendanceMap, LocationMapPin } from '../../components/maps/LocationAttendanceMap';
import { useRealtimeEvent } from '../../context/RealtimeContext';
import { useAuth } from '../../context/AuthContext';
import { formatJoinTime, formatMinutesOffset, formatTimeShort } from '../../utils/urlUtils';
import {
  calculateClientDistanceMeters,
  formatCoordinates,
  formatDistanceMeters,
} from '../../utils/geoUtils';
import {
  MapPin,
  Crosshair,
  CheckCircle2,
  AlertCircle,
  Radio,
  ShieldCheck,
  Navigation,
  RefreshCw,
} from 'lucide-react';

interface DetectedPosition {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  detectedAt: string;
  source: 'gps' | 'manual_pin';
}

export const StudentLocationCheckInPage: React.FC = () => {
  const { user } = useAuth();
  const [sessions, setSessions] = useState<LocationAttendanceSession[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [detectedPos, setDetectedPos] = useState<DetectedPosition | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [manualPinMode, setManualPinMode] = useState(false);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const fetchSessions = useCallback(async () => {
    try {
      const res = await api.get<{ success: boolean; sessions: LocationAttendanceSession[] }>(
        '/location-attendance/sessions'
      );
      if (res.success) {
        setSessions(res.sessions);
        setSelectedSessionId((prev) => {
          if (prev && res.sessions.some((s) => s.session_id === prev)) return prev;
          const liveFirst = res.sessions.find((s) => s.status === 'Live') || res.sessions[0];
          return liveFirst ? liveFirst.session_id : '';
        });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Unable to load location check-in sessions' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSessions();
  }, [fetchSessions]);

  useRealtimeEvent(
    ['location_session:created', 'location_session:updated', 'attendance:updated'],
    () => {
      fetchSessions();
    }
  );

  const handleDetectMyLocation = () => {
    if (!navigator.geolocation) {
      setManualPinMode(true);
      setFeedback({
        type: 'error',
        message: 'Browser GPS is unavailable here. Tap your current location on the Kaduna Polytechnic map below to continue.',
      });
      return;
    }

    setDetecting(true);
    setFeedback(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setManualPinMode(false);
        setDetectedPos({
          latitude: Number(pos.coords.latitude.toFixed(6)),
          longitude: Number(pos.coords.longitude.toFixed(6)),
          accuracy: pos.coords.accuracy ? Math.round(pos.coords.accuracy) : null,
          detectedAt: new Date().toISOString(),
          source: 'gps',
        });
        setDetecting(false);
      },
      (geoErr) => {
        setDetecting(false);
        const rawMsg = (geoErr.message || '').toLowerCase();
        const isPolicyBlock = rawMsg.includes('permissions policy') || rawMsg.includes('secure origins');
        let msg = 'Could not detect your GPS location.';
        if (geoErr.code === 1) {
          msg = isPolicyBlock
            ? 'GPS access is blocked by the embedded browser preview. Tap your current spot on the Kaduna Polytechnic map below as a fallback, or open the app in a standalone tab for native GPS.'
            : 'Location permission was denied in your browser. Enable location access in site settings, or tap your current spot on the Kaduna Polytechnic map below.';
        } else if (geoErr.code === 2) {
          msg = 'GPS position is unavailable indoors. Tap your spot on the Kaduna Polytechnic map below or retry near a window.';
        } else if (geoErr.code === 3) {
          msg = 'Location detection timed out. Retry GPS or tap your spot on the Kaduna Polytechnic map below.';
        }
        setManualPinMode(true);
        setFeedback({ type: 'error', message: msg });
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  };

  const handleCheckIn = async (session: LocationAttendanceSession) => {
    if (!detectedPos) {
      setManualPinMode(true);
      setFeedback({
        type: 'error',
        message:
          'Click "Detect My Current Location" above, or tap your spot directly on the Kaduna Polytechnic map to set your check-in coordinates.',
      });
      return;
    }

    setSubmittingId(session.session_id);
    setFeedback(null);
    try {
      const res = await api.post<{
        success: boolean;
        message: string;
        quota_exceeded?: boolean;
        session?: LocationAttendanceSession;
      }>(`/location-attendance/sessions/${session.session_id}/check-in`, {
        latitude: detectedPos.latitude,
        longitude: detectedPos.longitude,
        accuracy_meters: detectedPos.accuracy,
        verification_method: detectedPos.source,
      });

      if (res.quota_exceeded) {
        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      }
      if (res.success) {
        setFeedback({ type: 'success', message: res.message });
        await fetchSessions();
      }
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setSubmittingId(null);
    }
  };

  const selectedSession = sessions.find((s) => s.session_id === selectedSessionId) || null;

  // Build map pin from live detectedPos (prioritized) or previously submitted server check-in
  const mapPins: LocationMapPin[] = [];
  if (selectedSession) {
    const myCheckin = selectedSession.my_checkin;
    if (detectedPos) {
      const previewDistance = calculateClientDistanceMeters(
        selectedSession.venue_latitude,
        selectedSession.venue_longitude,
        detectedPos.latitude,
        detectedPos.longitude
      );
      mapPins.push({
        id: 'student-live-gps',
        label: user?.full_name || 'Your Detected Location',
        sublabel: detectedPos.source === 'manual_pin' ? 'Manual Map Pin Fallback' : 'Current GPS Reading',
        latitude: detectedPos.latitude,
        longitude: detectedPos.longitude,
        accuracy_meters: detectedPos.accuracy,
        distance_meters: previewDistance,
        within_geofence: previewDistance <= selectedSession.radius_meters,
      });
    } else if (myCheckin && myCheckin.latitude !== null && myCheckin.longitude !== null) {
      mapPins.push({
        id: 'student-recorded-gps',
        label: user?.full_name || 'Your Check-In Location',
        sublabel: myCheckin.matric_no,
        latitude: myCheckin.latitude,
        longitude: myCheckin.longitude,
        accuracy_meters: myCheckin.accuracy_meters,
        distance_meters: myCheckin.distance_meters,
        within_geofence: myCheckin.within_geofence,
        is_late: myCheckin.is_late_by_checkin_time,
        detected_address: myCheckin.detected_address,
      });
    }
  }

  const liveDistancePreview =
    selectedSession && detectedPos
      ? calculateClientDistanceMeters(
          selectedSession.venue_latitude,
          selectedSession.venue_longitude,
          detectedPos.latitude,
          detectedPos.longitude
        )
      : null;

  return (
    <div className="space-y-5">
      {/* Header + Consent Action */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight">
            Location-Verified Class Check-In
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Verify your physical presence inside the Kaduna Polytechnic lecture venue geofence
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={fetchSessions}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh Sessions
          </button>
          <button
            type="button"
            onClick={handleDetectMyLocation}
            disabled={detecting}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-900 text-white text-xs font-semibold hover:bg-emerald-950 disabled:opacity-50"
          >
            <Crosshair className="h-4 w-4" />
            {detecting
              ? 'Detecting GPS Location...'
              : detectedPos
              ? 'Refresh My GPS Location'
              : 'Detect My Current Location'}
          </button>
        </div>
      </div>

      {/* Explicit Consent & Privacy Notice + GPS Status Bar */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs">
        <div className="flex items-start gap-2.5">
          <ShieldCheck className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5" />
          <div className="text-slate-600">
            <span className="font-semibold text-slate-900">Explicit Location Consent:</span> Your coordinates are only captured when you click{' '}
            <em>Detect My Current Location</em> (or tap the map fallback) and are used strictly to verify proximity to your Kaduna Polytechnic lecture hall.
          </div>
        </div>

        {detectedPos ? (
          <div className="shrink-0 px-3 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-950 font-mono text-[11px] font-semibold">
            {detectedPos.source === 'manual_pin' ? 'Map Pin: ' : 'GPS: '}
            {formatCoordinates(detectedPos.latitude, detectedPos.longitude)}
            {detectedPos.accuracy ? ` (±${detectedPos.accuracy} m)` : ''}
          </div>
        ) : (
          <div className="shrink-0 px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-slate-500 text-[11px] font-medium">
            GPS not detected yet
          </div>
        )}
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 text-xs ${
            feedback.type === 'success'
              ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
              : 'bg-rose-50 text-rose-900 border-rose-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button onClick={() => setFeedback(null)} className="font-semibold hover:underline shrink-0">
            Dismiss
          </button>
        </div>
      )}

      {loading ? (
        <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-xs text-slate-400">
          Loading location check-in sessions...
        </div>
      ) : sessions.length === 0 ? (
        <div className="bg-white rounded-xl border border-dashed border-slate-300 p-10 text-center space-y-2">
          <MapPin className="h-8 w-8 text-slate-400 mx-auto" />
          <p className="text-sm font-bold text-slate-800">No Location Check-In Sessions Yet</p>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            When your course lecturer opens a geofenced physical attendance session at Kaduna Polytechnic, it will appear here so you can check in with your location.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Interactive Google Map Panel (shown first on mobile so Kaduna Polytechnic map is immediately visible) */}
          <div className="lg:col-span-7 order-first lg:order-last">
            {selectedSession && (
              <div className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 space-y-3.5">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      {selectedSession.course_code} · {selectedSession.venue_name}
                    </h3>
                    <p className="text-xs text-slate-500">
                      Acceptable check-in zone: within{' '}
                      <strong className="text-emerald-900">{selectedSession.radius_meters} meters</strong> of lecture hall
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setManualPinMode((prev) => !prev)}
                      className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold transition-colors ${
                        manualPinMode
                          ? 'bg-emerald-900 text-white border-emerald-900'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {manualPinMode ? 'Map Pin Mode Active' : 'Pin Spot on Map'}
                    </button>

                    {liveDistancePreview !== null && (
                      <div
                        className={`px-3 py-1.5 rounded-lg border text-xs font-semibold tabular-nums ${
                          liveDistancePreview <= selectedSession.radius_meters
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                            : 'bg-rose-50 border-rose-200 text-rose-900'
                        }`}
                      >
                        Distance: {formatDistanceMeters(liveDistancePreview)} (
                        {liveDistancePreview <= selectedSession.radius_meters ? 'In Zone' : 'Outside Zone'})
                      </div>
                    )}
                  </div>
                </div>

                <LocationAttendanceMap
                  venueCenter={{
                    lat: selectedSession.venue_latitude,
                    lng: selectedSession.venue_longitude,
                  }}
                  venueName={selectedSession.venue_name}
                  venueAddress={selectedSession.venue_address}
                  radiusMeters={selectedSession.radius_meters}
                  pins={mapPins}
                  interactiveVenuePick={manualPinMode}
                  interactiveHint="Tap your current building/spot on the Kaduna Polytechnic map to set your check-in location"
                  onPickVenueLocation={({ lat, lng }) => {
                    setDetectedPos({
                      latitude: Number(lat.toFixed(6)),
                      longitude: Number(lng.toFixed(6)),
                      accuracy: null,
                      detectedAt: new Date().toISOString(),
                      source: 'manual_pin',
                    });
                    setFeedback({
                      type: 'success',
                      message: 'Map pin placed! Now click "Verify Location & Check In" on your live session card.',
                    });
                  }}
                  focusTarget={
                    detectedPos
                      ? { lat: detectedPos.latitude, lng: detectedPos.longitude }
                      : {
                          lat: selectedSession.venue_latitude,
                          lng: selectedSession.venue_longitude,
                        }
                  }
                  heightClassName="h-[340px] sm:h-[380px]"
                />

                {selectedSession.my_checkin?.detected_address && (
                  <p className="text-[11px] text-slate-600 bg-slate-50 px-3 py-2 rounded-lg border border-slate-200">
                    Verified Check-In Area: <strong>{selectedSession.my_checkin.detected_address}</strong>
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Session Cards */}
          <div className="lg:col-span-5 space-y-3 order-last lg:order-first">
            {sessions.map((s) => {
              const myCheckin = s.my_checkin;
              const isSelected = s.session_id === selectedSessionId;
              const canCheckIn = s.status === 'Live';
              return (
                <div
                  key={s.session_id}
                  onClick={() => setSelectedSessionId(s.session_id)}
                  className={`cursor-pointer rounded-xl border p-4 space-y-3 transition-colors ${
                    isSelected
                      ? 'bg-emerald-50/40 border-emerald-700 ring-1 ring-emerald-700/30'
                      : 'bg-white border-slate-200 hover:border-emerald-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold text-emerald-900">
                      {s.course_code} · {s.venue_name}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {s.status === 'Live' && (
                        <Radio className="h-3.5 w-3.5 text-emerald-600 animate-pulse" />
                      )}
                      <Badge status={s.status} size="sm" />
                    </div>
                  </div>

                  <div>
                    <h2 className="text-sm font-bold text-slate-900">{s.title}</h2>
                    <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                      {s.attendance_date} ({s.session_period}) · Start {formatTimeShort(s.scheduled_start_time)} ·{' '}
                      {s.radius_meters}m radius
                    </p>
                  </div>

                  {/* Check-in Result Box */}
                  <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/80 text-xs space-y-1 tabular-nums">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Verification Status</span>
                      {myCheckin?.checked_in_at ? (
                        <span
                          className={`font-semibold ${
                            myCheckin.within_geofence ? 'text-emerald-800' : 'text-rose-700'
                          }`}
                        >
                          {myCheckin.within_geofence ? 'Inside Geofence' : 'Outside Geofence'} (
                          {formatDistanceMeters(myCheckin.distance_meters)})
                        </span>
                      ) : (
                        <span className="text-slate-400">Not checked in yet</span>
                      )}
                    </div>
                    {myCheckin?.checked_in_at && (
                      <div className="flex items-center justify-between">
                        <span className="text-slate-500">Recorded Time</span>
                        <span className="font-mono text-slate-800">
                          {formatJoinTime(myCheckin.checked_in_at)} (
                          {formatMinutesOffset(myCheckin.minutes_offset, s.grace_minutes)})
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Lecturer Mark</span>
                      {myCheckin?.marked_status ? (
                        <Badge status={myCheckin.marked_status} size="sm" />
                      ) : (
                        <span className="text-slate-400">Pending</span>
                      )}
                    </div>
                  </div>

                  {canCheckIn ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedSessionId(s.session_id);
                        handleCheckIn(s);
                      }}
                      disabled={submittingId === s.session_id}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-900 text-white text-xs font-semibold hover:bg-emerald-950 disabled:opacity-50"
                    >
                      <Navigation className="h-3.5 w-3.5" />
                      {submittingId === s.session_id
                        ? 'Verifying Location...'
                        : myCheckin?.checked_in_at
                        ? 'Re-Verify Location & Check In'
                        : 'Verify Location & Check In'}
                    </button>
                  ) : (
                    <p className="text-[11px] text-slate-400">
                      {s.status === 'Ended'
                        ? 'Session closed — location log finalized.'
                        : 'Session scheduled — check-in opens when lecturer sets it Live.'}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
