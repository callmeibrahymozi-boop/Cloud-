import React, { useState, useEffect, useCallback } from 'react';
import { api } from '../../api';
import {
  AttendanceStatus,
  Course,
  LocationAttendanceSession,
  SessionPeriod,
  SystemSettings,
} from '../../types';
import { Badge } from '../../components/common/Badge';
import { Modal } from '../../components/common/Modal';
import { LocationAttendanceMap, LocationMapPin } from '../../components/maps/LocationAttendanceMap';
import { useRealtimeEvent } from '../../context/RealtimeContext';
import { formatJoinTime, formatMinutesOffset, formatTimeShort } from '../../utils/urlUtils';
import { formatCoordinates, formatDistanceMeters } from '../../utils/geoUtils';
import {
  MapPin,
  Plus,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Crosshair,
  Wand2,
  Send,
  Play,
  Square,
  Users,
  SlidersHorizontal,
} from 'lucide-react';

function getTodayDateString() {
  return new Date().toISOString().split('T')[0];
}

function getDefaultDateTimeLocal() {
  const now = new Date();
  now.setSeconds(0, 0);
  const offsetMs = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - offsetMs).toISOString().slice(0, 16);
}

export const LocationAttendancePage: React.FC = () => {
  const [courses, setCourses] = useState<Course[]>([]);
  const [sessions, setSessions] = useState<LocationAttendanceSession[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [campusDefaults, setCampusDefaults] = useState<{
    name: string;
    lat: number;
    lng: number;
    radius: number;
  }>({
    name: 'Kaduna Polytechnic Main Campus (Tudun Wada)',
    lat: 10.523,
    lng: 7.414,
    radius: 150,
  });

  // Create Modal state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [courseId, setCourseId] = useState('');
  const [title, setTitle] = useState('');
  const [venueName, setVenueName] = useState('ICT / Computer Science Complex (Tudun Wada)');
  const [venueAddress, setVenueAddress] = useState('');
  const [venueLat, setVenueLat] = useState(10.523);
  const [venueLng, setVenueLng] = useState(7.414);
  const [radiusMeters, setRadiusMeters] = useState(150);
  const [attendanceDate, setAttendanceDate] = useState(getTodayDateString());
  const [sessionPeriod, setSessionPeriod] = useState<SessionPeriod>('Morning');
  const [scheduledStart, setScheduledStart] = useState(getDefaultDateTimeLocal());
  const [graceMinutes, setGraceMinutes] = useState(15);
  const [mapFocus, setMapFocus] = useState<{ lat: number; lng: number; zoom?: number } | null>(null);
  const [locatingSelf, setLocatingSelf] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Edit geofence modal state
  const [showEditVenueModal, setShowEditVenueModal] = useState(false);
  const [editVenueName, setEditVenueName] = useState('');
  const [editVenueLat, setEditVenueLat] = useState(10.523);
  const [editVenueLng, setEditVenueLng] = useState(7.414);
  const [editRadiusMeters, setEditRadiusMeters] = useState(150);
  const [editMapFocus, setEditMapFocus] = useState<{ lat: number; lng: number; zoom?: number } | null>(null);
  const [savingVenue, setSavingVenue] = useState(false);

  // Feedback & actions
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [committing, setCommitting] = useState(false);

  const fetchData = useCallback(async () => {
    try {
      const [crsRes, sessRes, sysRes] = await Promise.all([
        api.get<{ success: boolean; courses: Course[] }>('/courses'),
        api.get<{ success: boolean; sessions: LocationAttendanceSession[] }>('/location-attendance/sessions'),
        api.get<{ success: boolean; settings: SystemSettings }>('/system/settings'),
      ]);

      if (sysRes.success && sysRes.settings) {
        const s = sysRes.settings;
        const nextDefaults = {
          name: s.campus_name || 'Kaduna Polytechnic Main Campus (Tudun Wada)',
          lat: s.campus_latitude ?? 10.523,
          lng: s.campus_longitude ?? 7.414,
          radius: s.default_geofence_radius_meters ?? 150,
        };
        setCampusDefaults(nextDefaults);
      }

      if (crsRes.success) {
        setCourses(crsRes.courses);
        if (crsRes.courses.length > 0 && !courseId) {
          setCourseId(crsRes.courses[0].course_id);
        }
      }
      if (sessRes.success) {
        setSessions(sessRes.sessions);
        setSelectedSessionId((prev) => {
          if (prev && sessRes.sessions.some((s) => s.session_id === prev)) return prev;
          const liveFirst = sessRes.sessions.find((s) => s.status === 'Live') || sessRes.sessions[0];
          return liveFirst ? liveFirst.session_id : '';
        });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to load location sessions' });
    } finally {
      setLoading(false);
    }
  }, [courseId]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useRealtimeEvent(
    [
      'location_session:created',
      'location_session:updated',
      'location_session:student_checked_in',
      'attendance:updated',
    ],
    (payload) => {
      if (payload?.session) {
        const incoming: LocationAttendanceSession = payload.session;
        setSessions((prev) => {
          const exists = prev.some((s) => s.session_id === incoming.session_id);
          if (exists) {
            return prev.map((s) => (s.session_id === incoming.session_id ? incoming : s));
          }
          return [incoming, ...prev];
        });
        if (payload.checkin) {
          const c = payload.checkin;
          setFeedback({
            type: c.within_geofence ? 'success' : 'error',
            message: `${c.full_name} checked in (${formatDistanceMeters(c.distance_meters)} from ${incoming.venue_name}, ${
              c.within_geofence ? 'Inside Geofence' : 'Outside Geofence'
            })`,
          });
        }
      } else {
        fetchData();
      }
    }
  );

  const selectedSession = sessions.find((s) => s.session_id === selectedSessionId) || null;

  const lookupAddressForCoords = async (lat: number, lng: number, onResult: (addr: string) => void) => {
    try {
      const res = await api.get<{
        success: boolean;
        formatted_address?: string | null;
        quota_exceeded?: boolean;
      }>(`/location-attendance/reverse-geocode?lat=${lat}&lng=${lng}`);
      if (res.formatted_address) {
        onResult(res.formatted_address);
      }
    } catch (err: any) {
      if (err?.status === 429) {
        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      }
    }
  };

  const handleUseCurrentGpsForVenue = (mode: 'create' | 'edit') => {
    if (!navigator.geolocation) {
      setFeedback({ type: 'error', message: 'Browser geolocation is not supported on this device.' });
      return;
    }
    setLocatingSelf(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        if (mode === 'create') {
          setVenueLat(lat);
          setVenueLng(lng);
          setMapFocus({ lat, lng, zoom: 17 });
          lookupAddressForCoords(lat, lng, (addr) => setVenueAddress(addr));
        } else {
          setEditVenueLat(lat);
          setEditVenueLng(lng);
          setEditMapFocus({ lat, lng, zoom: 17 });
        }
        setLocatingSelf(false);
      },
      (geoErr) => {
        setLocatingSelf(false);
        setFeedback({
          type: 'error',
          message:
            geoErr.code === 1
              ? 'Browser GPS permission was denied. Click directly on the Kaduna Polytechnic map below to pin your lecture hall coordinates.'
              : geoErr.message || 'Unable to read current GPS coordinates. You can click on the Kaduna Polytechnic map directly.',
        });
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  };

  const openCreateModal = () => {
    setVenueLat(campusDefaults.lat);
    setVenueLng(campusDefaults.lng);
    setRadiusMeters(campusDefaults.radius);
    setVenueAddress('');
    setScheduledStart(getDefaultDateTimeLocal());
    setMapFocus({ lat: campusDefaults.lat, lng: campusDefaults.lng, zoom: 16 });
    setShowCreateModal(true);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!courseId || !title.trim() || !venueName.trim()) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await api.post<{
        success: boolean;
        message: string;
        session: LocationAttendanceSession;
      }>('/location-attendance/sessions', {
        course_id: courseId,
        title: title.trim(),
        venue_name: venueName.trim(),
        venue_address: venueAddress.trim() || undefined,
        venue_latitude: venueLat,
        venue_longitude: venueLng,
        radius_meters: radiusMeters,
        attendance_date: attendanceDate,
        session_period: sessionPeriod,
        scheduled_start_time: new Date(scheduledStart).toISOString(),
        grace_minutes: Number(graceMinutes),
        status: 'Live',
      });
      if (res.success && res.session) {
        setSessions((prev) => [res.session, ...prev.filter((s) => s.session_id !== res.session.session_id)]);
        setSelectedSessionId(res.session.session_id);
        setShowCreateModal(false);
        setTitle('');
        setVenueAddress('');
        setFeedback({ type: 'success', message: res.message });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  const openEditVenue = () => {
    if (!selectedSession) return;
    setEditVenueName(selectedSession.venue_name);
    setEditVenueLat(selectedSession.venue_latitude);
    setEditVenueLng(selectedSession.venue_longitude);
    setEditRadiusMeters(selectedSession.radius_meters);
    setEditMapFocus({
      lat: selectedSession.venue_latitude,
      lng: selectedSession.venue_longitude,
      zoom: 16,
    });
    setShowEditVenueModal(true);
  };

  const handleSaveEditedVenue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSession) return;
    setSavingVenue(true);
    try {
      const res = await api.patch<{
        success: boolean;
        message: string;
        session: LocationAttendanceSession;
      }>(`/location-attendance/sessions/${selectedSession.session_id}/venue`, {
        venue_name: editVenueName.trim(),
        venue_latitude: editVenueLat,
        venue_longitude: editVenueLng,
        radius_meters: editRadiusMeters,
      });
      if (res.success && res.session) {
        setSessions((prev) => prev.map((s) => (s.session_id === res.session.session_id ? res.session : s)));
        setShowEditVenueModal(false);
        setFeedback({ type: 'success', message: res.message });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setSavingVenue(false);
    }
  };

  const handleStatusChange = async (status: 'Scheduled' | 'Live' | 'Ended') => {
    if (!selectedSession) return;
    try {
      const res = await api.patch<{
        success: boolean;
        message: string;
        session: LocationAttendanceSession;
      }>(`/location-attendance/sessions/${selectedSession.session_id}/status`, { status });
      if (res.success && res.session) {
        setSessions((prev) => prev.map((s) => (s.session_id === res.session.session_id ? res.session : s)));
        setFeedback({ type: 'success', message: res.message });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message });
    }
  };

  const handleMarkParticipant = async (studentId: string, status: AttendanceStatus) => {
    if (!selectedSession) return;
    try {
      const res = await api.patch<{ success: boolean; session: LocationAttendanceSession }>(
        `/location-attendance/sessions/${selectedSession.session_id}/mark`,
        { student_id: studentId, status }
      );
      if (res.success && res.session) {
        setSessions((prev) => prev.map((s) => (s.session_id === res.session.session_id ? res.session : s)));
      }
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message });
    }
  };

  const handleAutoMarkByLocation = async () => {
    if (!selectedSession) return;
    const records = selectedSession.checkins.map((c) => {
      let status: AttendanceStatus = 'Absent';
      if (c.checked_in_at && c.within_geofence) {
        status = c.is_late_by_checkin_time ? 'Late' : 'Present';
      }
      return { student_id: c.student_id, status };
    });

    try {
      const res = await api.patch<{ success: boolean; session: LocationAttendanceSession }>(
        `/location-attendance/sessions/${selectedSession.session_id}/mark`,
        { records }
      );
      if (res.success && res.session) {
        setSessions((prev) => prev.map((s) => (s.session_id === res.session.session_id ? res.session : s)));
        setFeedback({
          type: 'success',
          message: `Auto-marked ${records.length} student(s) based on the ${selectedSession.radius_meters}m geofence & ${selectedSession.grace_minutes}m punctuality window.`,
        });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message });
    }
  };

  const handleCommitAttendance = async () => {
    if (!selectedSession) return;
    setCommitting(true);
    try {
      const res = await api.post<{
        success: boolean;
        message: string;
        session: LocationAttendanceSession;
      }>(`/location-attendance/sessions/${selectedSession.session_id}/commit`, {});
      if (res.success && res.session) {
        setSessions((prev) => prev.map((s) => (s.session_id === res.session.session_id ? res.session : s)));
        setFeedback({ type: 'success', message: res.message });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setCommitting(false);
    }
  };

  const checkedInCount = selectedSession
    ? selectedSession.checkins.filter((c) => c.checked_in_at).length
    : 0;
  const insideCount = selectedSession
    ? selectedSession.checkins.filter((c) => c.checked_in_at && c.within_geofence).length
    : 0;
  const outsideCount = selectedSession
    ? selectedSession.checkins.filter((c) => c.checked_in_at && !c.within_geofence).length
    : 0;

  const studentPins: LocationMapPin[] = selectedSession
    ? selectedSession.checkins
        .filter((c) => c.latitude !== null && c.longitude !== null)
        .map((c) => ({
          id: c.student_id,
          label: c.full_name,
          sublabel: c.matric_no || c.email,
          latitude: c.latitude!,
          longitude: c.longitude!,
          accuracy_meters: c.accuracy_meters,
          distance_meters: c.distance_meters,
          within_geofence: c.within_geofence,
          is_late: c.is_late_by_checkin_time,
          checked_in_at: c.checked_in_at,
          detected_address: c.detected_address,
        }))
    : [];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight">
            Location-Verified Attendance (Geofencing)
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Define classroom GPS coordinates and geofence radius on Google Maps · Detect student proximity in real time · Commit verified attendance
          </p>
        </div>

        <button
          onClick={openCreateModal}
          disabled={courses.length === 0}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-950 transition-colors disabled:opacity-50"
        >
          <Plus className="h-4 w-4" />
          Launch Location Check-In
        </button>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border flex items-center justify-between text-xs ${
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
          <button onClick={() => setFeedback(null)} className="font-semibold hover:underline">
            Dismiss
          </button>
        </div>
      )}

      {courses.length === 0 && !loading ? (
        <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-xs text-slate-500">
          You have no assigned courses yet. Ask the Administrator to assign courses before creating location check-in sessions.
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Sessions List */}
          <div className="lg:col-span-4 space-y-3">
            <div className="flex items-center justify-between px-1">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Location Sessions ({sessions.length})
              </h2>
              <button
                onClick={fetchData}
                className="text-xs text-emerald-800 hover:underline inline-flex items-center gap-1"
              >
                <RefreshCw className="h-3 w-3" />
                Refresh
              </button>
            </div>

            {loading ? (
              <div className="bg-white rounded-xl border border-slate-200 p-6 text-center text-xs text-slate-400">
                Loading sessions...
              </div>
            ) : sessions.length === 0 ? (
              <div className="bg-white rounded-xl border border-dashed border-slate-300 p-6 text-center space-y-2">
                <MapPin className="h-7 w-7 text-slate-400 mx-auto" />
                <p className="text-xs font-semibold text-slate-700">No Location Sessions Active</p>
                <p className="text-[11px] text-slate-500">
                  Launch a geofenced roll call session to detect and verify enrolled students&apos; physical presence in the lecture hall.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {sessions.map((s) => {
                  const active = s.session_id === selectedSessionId;
                  const sChecked = s.checkins.filter((c) => c.checked_in_at).length;
                  return (
                    <button
                      key={s.session_id}
                      onClick={() => setSelectedSessionId(s.session_id)}
                      className={`w-full text-left p-4 rounded-xl border transition-colors ${
                        active
                          ? 'bg-emerald-950 text-white border-emerald-950'
                          : 'bg-white border-slate-200 hover:border-emerald-300 text-slate-900'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`font-mono text-[11px] font-bold ${
                            active ? 'text-emerald-300' : 'text-emerald-900'
                          }`}
                        >
                          {s.course_code} · {s.radius_meters}m zone
                        </span>
                        <Badge status={s.status} size="sm" />
                      </div>
                      <p className="text-sm font-semibold mt-1 line-clamp-1">{s.title}</p>
                      <p
                        className={`text-[11px] mt-0.5 line-clamp-1 ${
                          active ? 'text-emerald-100/90' : 'text-slate-600'
                        }`}
                      >
                        Venue: {s.venue_name}
                      </p>
                      <p
                        className={`text-[11px] mt-1 tabular-nums ${
                          active ? 'text-emerald-200/80' : 'text-slate-500'
                        }`}
                      >
                        {s.attendance_date} · {formatTimeShort(s.scheduled_start_time)} · {sChecked}/
                        {s.checkins.length} detected
                      </p>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Live Map & Student Detection Inspector */}
          <div className="lg:col-span-8">
            {!selectedSession ? (
              <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-xs text-slate-400">
                Select a location session or launch a new geofenced roll call to monitor student GPS detections.
              </div>
            ) : (
              <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                {/* Session Header */}
                <div className="p-5 border-b border-slate-100 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-emerald-900">
                          {selectedSession.course_code}
                        </span>
                        <span className="text-slate-300">·</span>
                        <span className="text-xs font-medium text-slate-700">
                          {selectedSession.venue_name}
                        </span>
                        <span className="text-slate-300">·</span>
                        <Badge status={selectedSession.status} size="sm" />
                        {selectedSession.attendance_committed && (
                          <span className="text-[11px] font-semibold text-emerald-800">
                            · Register Committed
                          </span>
                        )}
                      </div>
                      <h2 className="text-lg font-bold text-slate-900 mt-1">{selectedSession.title}</h2>
                      <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                        {selectedSession.attendance_date} ({selectedSession.session_period}) · Start{' '}
                        <strong className="text-slate-800">
                          {formatTimeShort(selectedSession.scheduled_start_time)}
                        </strong>{' '}
                        · Radius:{' '}
                        <strong className="text-emerald-900">{selectedSession.radius_meters} m</strong> · Grace:{' '}
                        <strong className="text-slate-800">{selectedSession.grace_minutes} min</strong>
                      </p>
                      {selectedSession.venue_address && (
                        <p className="text-[11px] text-slate-500 mt-0.5">{selectedSession.venue_address}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={openEditVenue}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <SlidersHorizontal className="h-3.5 w-3.5" />
                        Edit Geofence
                      </button>
                      {selectedSession.status !== 'Live' && (
                        <button
                          onClick={() => handleStatusChange('Live')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-50 text-emerald-900 border border-emerald-200 text-xs font-semibold hover:bg-emerald-100"
                        >
                          <Play className="h-3.5 w-3.5" />
                          Set Live
                        </button>
                      )}
                      {selectedSession.status !== 'Ended' && (
                        <button
                          onClick={() => handleStatusChange('Ended')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 text-slate-700 border border-slate-200 text-xs font-semibold hover:bg-slate-200"
                        >
                          <Square className="h-3.5 w-3.5" />
                          End Session
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Interactive Google Map */}
                  <div className="space-y-2">
                    <LocationAttendanceMap
                      venueCenter={{
                        lat: selectedSession.venue_latitude,
                        lng: selectedSession.venue_longitude,
                      }}
                      venueName={selectedSession.venue_name}
                      venueAddress={selectedSession.venue_address}
                      radiusMeters={selectedSession.radius_meters}
                      pins={studentPins}
                      focusTarget={{
                        lat: selectedSession.venue_latitude,
                        lng: selectedSession.venue_longitude,
                      }}
                      heightClassName="h-[340px]"
                    />
                    <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-600 px-1">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2.5 w-2.5 rounded-full bg-emerald-950" /> Venue Center (H)
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2.5 w-2.5 rounded-full bg-emerald-600" /> Inside Geofence (On Time)
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2.5 w-2.5 rounded-full bg-amber-600" /> Inside Geofence (Late)
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2.5 w-2.5 rounded-full bg-rose-600" /> Outside Geofence
                      </span>
                    </div>
                  </div>

                  {/* Counters */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs tabular-nums">
                    <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/70">
                      <span className="text-[11px] text-slate-500">Enrolled</span>
                      <p className="text-base font-bold text-slate-900">{selectedSession.checkins.length}</p>
                    </div>
                    <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/70">
                      <span className="text-[11px] text-slate-600">GPS Detected</span>
                      <p className="text-base font-bold text-slate-900">{checkedInCount}</p>
                    </div>
                    <div className="p-2.5 rounded-lg bg-emerald-50/70 border border-emerald-200/80">
                      <span className="text-[11px] text-emerald-900">Inside Geofence</span>
                      <p className="text-base font-bold text-emerald-950">{insideCount}</p>
                    </div>
                    <div className="p-2.5 rounded-lg bg-rose-50/70 border border-rose-200/80">
                      <span className="text-[11px] text-rose-900">Outside Geofence</span>
                      <p className="text-base font-bold text-rose-950">{outsideCount}</p>
                    </div>
                  </div>
                </div>

                {/* Action Bar */}
                <div className="px-5 py-3 bg-slate-50/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs text-slate-600">
                    <Users className="h-4 w-4 text-slate-400" />
                    <span>
                      Review student proximity and arrival times before committing official attendance.
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleAutoMarkByLocation}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-semibold text-slate-800 hover:bg-slate-100"
                    >
                      <Wand2 className="h-3.5 w-3.5 text-emerald-800" />
                      Auto-Mark by Location &amp; Time
                    </button>
                    <button
                      type="button"
                      onClick={handleCommitAttendance}
                      disabled={committing}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-900 text-white text-xs font-semibold hover:bg-emerald-950 disabled:opacity-50"
                    >
                      <Send className="h-3.5 w-3.5" />
                      {committing ? 'Committing...' : 'Commit Official Attendance'}
                    </button>
                  </div>
                </div>

                {/* Student Check-In Table */}
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold uppercase tracking-wider text-[11px]">
                      <tr>
                        <th className="py-3 px-4">Student</th>
                        <th className="py-3 px-4">Geofence Distance</th>
                        <th className="py-3 px-4">Check-In &amp; Punctuality</th>
                        <th className="py-3 px-4">Accuracy</th>
                        <th className="py-3 px-4 text-right">Attendance Mark</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 tabular-nums">
                      {selectedSession.checkins.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-8 text-center text-slate-400">
                            No students enrolled in this course yet.
                          </td>
                        </tr>
                      ) : (
                        selectedSession.checkins.map((c) => (
                          <tr key={c.student_id} className="hover:bg-slate-50/80">
                            <td className="py-3 px-4">
                              <p className="font-semibold text-slate-900">{c.full_name}</p>
                              <p className="font-mono text-[11px] text-slate-500">
                                {c.matric_no || c.email}
                              </p>
                            </td>
                            <td className="py-3 px-4">
                              {c.checked_in_at ? (
                                <div className="space-y-0.5">
                                  <span
                                    className={`inline-flex items-center gap-1 font-semibold ${
                                      c.within_geofence ? 'text-emerald-800' : 'text-rose-700'
                                    }`}
                                  >
                                    {formatDistanceMeters(c.distance_meters)} ·{' '}
                                    {c.within_geofence ? 'In Zone' : 'Outside'}
                                  </span>
                                  {c.detected_address && (
                                    <p className="text-[11px] text-slate-500 max-w-[210px] truncate">
                                      {c.detected_address}
                                    </p>
                                  )}
                                </div>
                              ) : (
                                <span className="text-slate-400">Not detected yet</span>
                              )}
                            </td>
                            <td className="py-3 px-4">
                              {c.checked_in_at ? (
                                <div>
                                  <p className="font-mono font-semibold text-slate-900">
                                    {formatJoinTime(c.checked_in_at)}
                                  </p>
                                  <p
                                    className={`text-[11px] font-medium ${
                                      c.is_late_by_checkin_time ? 'text-amber-700' : 'text-emerald-800'
                                    }`}
                                  >
                                    {formatMinutesOffset(c.minutes_offset, selectedSession.grace_minutes)}
                                  </p>
                                </div>
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                            <td className="py-3 px-4 text-slate-600 font-mono text-[11px]">
                              {c.checked_in_at ? (
                                <div className="space-y-0.5">
                                  <span>{c.accuracy_meters !== null ? `±${c.accuracy_meters} m` : '—'}</span>
                                  <p className="font-sans text-[10px] text-slate-500">
                                    {c.verification_method === 'manual_pin' ? 'Map Pin Fallback' : 'Device GPS'}
                                  </p>
                                </div>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="py-3 px-4 text-right">
                              <div className="inline-flex items-center gap-1">
                                {(['Present', 'Late', 'Absent'] as AttendanceStatus[]).map((st) => {
                                  const active = c.marked_status === st;
                                  const styles =
                                    st === 'Present'
                                      ? active
                                        ? 'bg-emerald-800 text-white border-emerald-800'
                                        : 'bg-white text-slate-600 border-slate-200 hover:border-emerald-400'
                                      : st === 'Late'
                                      ? active
                                        ? 'bg-amber-500 text-white border-amber-500'
                                        : 'bg-white text-slate-600 border-slate-200 hover:border-amber-400'
                                      : active
                                      ? 'bg-rose-600 text-white border-rose-600'
                                      : 'bg-white text-slate-600 border-slate-200 hover:border-rose-400';
                                  return (
                                    <button
                                      key={st}
                                      type="button"
                                      onClick={() => handleMarkParticipant(c.student_id, st)}
                                      className={`px-2.5 py-1 rounded-md border text-[11px] font-semibold transition-colors ${styles}`}
                                    >
                                      {st}
                                    </button>
                                  );
                                })}
                              </div>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Launch Location Session Modal */}
      <Modal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        title="Launch Location-Verified Attendance Session"
        subtitle="Pin the lecture hall on Google Maps and set the acceptable check-in radius."
        maxWidth="2xl"
      >
        <form onSubmit={handleCreateSubmit} className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Assigned Course</label>
              <select
                required
                value={courseId}
                onChange={(e) => setCourseId(e.target.value)}
                className="w-full p-2.5 border border-slate-300 rounded-lg bg-white"
              >
                {courses.map((c) => (
                  <option key={c.course_id} value={c.course_id}>
                    {c.course_code} — {c.course_title}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Lecture Session Title</label>
              <input
                type="text"
                required
                placeholder="e.g. Week 9 Physical Lecture Roll Call"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full p-2.5 border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Venue / Lecture Hall Name</label>
              <input
                type="text"
                required
                placeholder="e.g. ICT / Computer Science Complex (Tudun Wada)"
                value={venueName}
                onChange={(e) => setVenueName(e.target.value)}
                className="w-full p-2.5 border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Class Date</label>
              <input
                type="date"
                required
                value={attendanceDate}
                onChange={(e) => setAttendanceDate(e.target.value)}
                className="w-full p-2.5 border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Session Period</label>
              <select
                value={sessionPeriod}
                onChange={(e) => setSessionPeriod(e.target.value as SessionPeriod)}
                className="w-full p-2.5 border border-slate-300 rounded-lg bg-white"
              >
                <option value="Morning">Morning</option>
                <option value="Afternoon">Afternoon</option>
                <option value="Evening">Evening</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Scheduled Start Time</label>
              <input
                type="datetime-local"
                required
                value={scheduledStart}
                onChange={(e) => setScheduledStart(e.target.value)}
                className="w-full p-2.5 border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Punctuality Grace Window (minutes)</label>
              <input
                type="number"
                min={0}
                max={60}
                required
                value={graceMinutes}
                onChange={(e) => setGraceMinutes(Number(e.target.value))}
                className="w-full p-2.5 border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          {/* Geofence Picker */}
          <div className="space-y-2 pt-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="font-semibold text-slate-800">Lecture Hall Geofence Coordinates</span>
                <p className="font-mono text-[11px] text-slate-500">
                  {formatCoordinates(venueLat, venueLng)} · Radius {radiusMeters} m
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setVenueLat(10.523);
                    setVenueLng(7.414);
                    setMapFocus({ lat: 10.523, lng: 7.414, zoom: 16 });
                    lookupAddressForCoords(10.523, 7.414, (addr) => setVenueAddress(addr));
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50"
                >
                  <MapPin className="h-3.5 w-3.5 text-emerald-800" />
                  Kadpoly Main (Tudun Wada)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setVenueLat(10.471);
                    setVenueLng(7.451);
                    setMapFocus({ lat: 10.471, lng: 7.451, zoom: 16 });
                    lookupAddressForCoords(10.471, 7.451, (addr) => setVenueAddress(addr));
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50"
                >
                  <MapPin className="h-3.5 w-3.5 text-emerald-800" />
                  Kadpoly Barnawa
                </button>
                <button
                  type="button"
                  onClick={() => handleUseCurrentGpsForVenue('create')}
                  disabled={locatingSelf}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 font-semibold hover:bg-emerald-100 disabled:opacity-50"
                >
                  <Crosshair className="h-3.5 w-3.5" />
                  {locatingSelf ? 'Detecting GPS...' : 'Use My Current Location'}
                </button>
              </div>
            </div>

            <LocationAttendanceMap
              venueCenter={{ lat: venueLat, lng: venueLng }}
              venueName={venueName || 'Selected Venue'}
              venueAddress={venueAddress || undefined}
              radiusMeters={radiusMeters}
              interactiveVenuePick={true}
              onPickVenueLocation={({ lat, lng }) => {
                const roundedLat = Number(lat.toFixed(6));
                const roundedLng = Number(lng.toFixed(6));
                setVenueLat(roundedLat);
                setVenueLng(roundedLng);
                lookupAddressForCoords(roundedLat, roundedLng, (addr) => setVenueAddress(addr));
              }}
              focusTarget={mapFocus}
              heightClassName="h-[260px]"
            />

            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between">
                <label className="font-semibold text-slate-700">
                  Geofence Radius: <span className="text-emerald-900">{radiusMeters} meters</span>
                </label>
                <div className="flex items-center gap-1">
                  {[50, 100, 150, 300, 500].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setRadiusMeters(preset)}
                      className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${
                        radiusMeters === preset
                          ? 'bg-emerald-900 text-white border-emerald-900'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {preset}m
                    </button>
                  ))}
                </div>
              </div>
              <input
                type="range"
                min={25}
                max={1000}
                step={25}
                value={radiusMeters}
                onChange={(e) => setRadiusMeters(Number(e.target.value))}
                className="w-full accent-emerald-900"
              />
            </div>

            {venueAddress && (
              <p className="text-[11px] text-slate-600 bg-slate-50 px-3 py-1.5 rounded-lg border border-slate-200">
                Detected Venue Address: <strong>{venueAddress}</strong>
              </p>
            )}
          </div>

          <div className="pt-3 border-t flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreateModal(false)}
              className="px-3.5 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-medium"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 bg-emerald-900 text-white rounded-lg font-semibold hover:bg-emerald-950 disabled:opacity-50"
            >
              {submitting ? 'Launching...' : 'Start Location Check-In'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Edit Geofence Modal */}
      <Modal
        isOpen={showEditVenueModal}
        onClose={() => setShowEditVenueModal(false)}
        title="Adjust Venue & Geofence Radius"
        subtitle="Distances for checked-in students will recalculate automatically."
        maxWidth="xl"
      >
        <form onSubmit={handleSaveEditedVenue} className="space-y-4 text-xs">
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Venue Name</label>
            <input
              type="text"
              required
              value={editVenueName}
              onChange={(e) => setEditVenueName(e.target.value)}
              className="w-full p-2.5 border border-slate-300 rounded-lg"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-slate-600">
              {formatCoordinates(editVenueLat, editVenueLng)}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setEditVenueLat(10.523);
                  setEditVenueLng(7.414);
                  setEditMapFocus({ lat: 10.523, lng: 7.414, zoom: 16 });
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50"
              >
                Kadpoly Main
              </button>
              <button
                type="button"
                onClick={() => handleUseCurrentGpsForVenue('edit')}
                disabled={locatingSelf}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 font-semibold hover:bg-emerald-100"
              >
                <Crosshair className="h-3.5 w-3.5" />
                Use Current GPS
              </button>
            </div>
          </div>

          <LocationAttendanceMap
            venueCenter={{ lat: editVenueLat, lng: editVenueLng }}
            venueName={editVenueName || 'Lecture Venue'}
            radiusMeters={editRadiusMeters}
            interactiveVenuePick={true}
            onPickVenueLocation={({ lat, lng }) => {
              setEditVenueLat(Number(lat.toFixed(6)));
              setEditVenueLng(Number(lng.toFixed(6)));
            }}
            focusTarget={editMapFocus}
            heightClassName="h-[240px]"
          />

          <div className="space-y-1.5">
            <label className="font-semibold text-slate-700">
              Geofence Radius: <span className="text-emerald-900">{editRadiusMeters} m</span>
            </label>
            <input
              type="range"
              min={25}
              max={1000}
              step={25}
              value={editRadiusMeters}
              onChange={(e) => setEditRadiusMeters(Number(e.target.value))}
              className="w-full accent-emerald-900"
            />
          </div>

          <div className="pt-3 border-t flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowEditVenueModal(false)}
              className="px-3.5 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-medium"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingVenue}
              className="px-4 py-2 bg-emerald-900 text-white rounded-lg font-semibold hover:bg-emerald-950 disabled:opacity-50"
            >
              {savingVenue ? 'Updating...' : 'Save Venue & Recalculate'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
