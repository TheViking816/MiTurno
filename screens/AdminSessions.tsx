import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { addShiftBreakNotice, PDF_FOOTER_MARGIN } from '../services/pdfFooter';
import { supabase, supabaseService } from '../services/supabaseService';

type EmployeeRow = {
  id: string;
  name: string | null;
};

type SessionRow = {
  id: string;
  user_id: string;
  clock_in: string;
  clock_out: string | null;
  location_id?: string | null;
};

type SessionEdit = SessionRow & {
  clockInLocal: string;
  clockOutLocal: string;
  saving?: boolean;
};

const toLocalInput = (iso: string | null) => {
  if (!iso) return '';
  const date = new Date(iso);
  const tzOffsetMs = date.getTimezoneOffset() * 60000;
  const local = new Date(date.getTime() - tzOffsetMs);
  return local.toISOString().slice(0, 16);
};
const toInputDate = (date: Date) => toLocalInput(date.toISOString()).slice(0, 10);

const AdminSessions: React.FC = () => {
  const navigate = useNavigate();
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [sessions, setSessions] = useState<SessionEdit[]>([]);
  const [historicalEmployees, setHistoricalEmployees] = useState<EmployeeRow[]>([]);
  const [employees, setEmployees] = useState<EmployeeRow[]>([]);
  const [exporting, setExporting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeLocationId, setActiveLocationId] = useState<string | null>(null);

  // Manual Session State
  const [showManual, setShowManual] = useState(false);
  const [manualUserId, setManualUserId] = useState('');
  const [selectedEmployeeId, setSelectedEmployeeId] = useState('');
  const [manualIn, setManualIn] = useState('');
  const [manualOut, setManualOut] = useState('');
  const [manualSaving, setManualSaving] = useState(false);

  useEffect(() => {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    setStartDate(toInputDate(start));
    setEndDate(toInputDate(now));

    // Default manual times to today
    const nowLocal = toLocalInput(new Date().toISOString());
    setManualIn(nowLocal);
    setManualOut(nowLocal);
  }, []);

  const employeeMap = useMemo(() => new Map([...employees, ...historicalEmployees].map((emp) => [emp.id, emp])), [employees, historicalEmployees]);
  const saving = manualSaving || sessions.some(session => session.saving);
  const busy = loading || saving || exporting;

  // Filter sessions by selected employee
  const filteredSessions = useMemo(() => {
    if (!selectedEmployeeId) return sessions;
    return sessions.filter((session) => session.user_id === selectedEmployeeId);
  }, [sessions, selectedEmployeeId]);

  // Format hours helper
  const formatHours = (hours: number) => hours.toFixed(2).replace('.', ',');

  // PDF export function
  const handleExportPdf = async () => {
    if (!startDate || !endDate || busy || loadError || !activeLocationId) return;
    setExporting(true);
    setError(null);
    try {
      let identity: { full_name: string; identity_document: string | null; social_security_number: string | null } | null = null;
      if (selectedEmployeeId) {
        const { data, error } = await supabase.from('employee_pdf_identity')
          .select('full_name, identity_document, social_security_number')
          .eq('employee_id', selectedEmployeeId)
          .maybeSingle();
        if (error) throw error;
        identity = data;
      }
      const rangeStart = new Date(`${startDate}T00:00:00`);
      const rangeEnd = new Date(`${endDate}T23:59:59.999`);
      const doc = new jsPDF();
      const rangeLabel = `${rangeStart.toLocaleDateString('es-ES')} - ${rangeEnd.toLocaleDateString('es-ES')}`;

      // Title and range
      doc.setFontSize(16);
      doc.text('Registro de Fichajes', 14, 18);
      doc.setFontSize(11);
      doc.text(`Rango: ${rangeLabel}`, 14, 26);

      let totalsY = 33;
      if (selectedEmployeeId) {
        const name = identity?.full_name || employeeMap.get(selectedEmployeeId)?.name || 'Sin nombre';
        const fields = [`Empleado: ${name}`];
        if (identity?.identity_document) fields.push(`DNI/NIE: ${identity.identity_document}`);
        if (identity?.social_security_number) fields.push(`N.º Seguridad Social: ${identity.social_security_number}`);
        const lines: string[] = doc.splitTextToSize(fields.join('  |  '), doc.internal.pageSize.getWidth() - 28);
        doc.text(lines, 14, totalsY);
        totalsY += 7 + (lines.length - 1) * 5;
      }

      // Calculate total hours
      const now = new Date();
      const totalHours = filteredSessions.reduce((sum, session) => {
        const clockIn = new Date(session.clock_in);
        const rawOut = session.clock_out ? new Date(session.clock_out) : now;
        const effectiveOut = rawOut > rangeEnd ? rangeEnd : rawOut;
        const durationMs = Math.max(0, effectiveOut.getTime() - Math.max(clockIn.getTime(), rangeStart.getTime()));
        return sum + durationMs / 36e5;
      }, 0);

      doc.text(`Total horas: ${formatHours(totalHours)}h`, 14, totalsY);

      // Detail table
      const detailRows = filteredSessions.map((session) => {
        const emp = employeeMap.get(session.user_id);
        const clockIn = new Date(session.clock_in);
        const rawOut = session.clock_out ? new Date(session.clock_out) : now;
        const effectiveOut = rawOut > rangeEnd ? rangeEnd : rawOut;
        const durationMs = Math.max(0, effectiveOut.getTime() - Math.max(clockIn.getTime(), rangeStart.getTime()));
        const durationHours = durationMs / 36e5;
        const clockOutLabel = session.clock_out
          ? new Date(session.clock_out).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
          : 'En curso';
        return [
          identity?.full_name || emp?.name || 'Sin nombre',
          clockIn.toLocaleDateString('es-ES'),
          clockIn.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }),
          clockOutLabel,
          `${formatHours(durationHours)}h`
        ];
      });

      autoTable(doc, {
        startY: totalsY + 8,
        margin: { bottom: PDF_FOOTER_MARGIN },
        head: [['Empleado', 'Fecha', 'Entrada', 'Salida', 'Horas']],
        body: detailRows.length ? detailRows : [['Sin registros', '-', '-', '-', '0,00h']]
      });

      const empName = selectedEmployeeId ? employeeMap.get(selectedEmployeeId)?.name?.replace(/\s+/g, '_') || 'empleado' : 'todos';
      addShiftBreakNotice(doc);
      doc.save(`fichajes-${empName}-${startDate}-a-${endDate}.pdf`);
    } catch (err) {
      console.error('Error exporting sessions:', err);
      setError('No se pudo descargar el PDF de fichajes. Vuelve a intentarlo.');
    } finally {
      setExporting(false);
    }
  };

  const fetchData = async (isCurrent: () => boolean) => {
    if (!startDate || !endDate) {
      setSessions([]);
      setLoadError(null);
      setLoading(false);
      return;
    }
    const rangeStart = new Date(`${startDate}T00:00:00`);
    const rangeEnd = new Date(`${endDate}T23:59:59.999`);
    if (Number.isNaN(rangeStart.getTime()) || Number.isNaN(rangeEnd.getTime()) || rangeEnd < rangeStart) {
      setLoadError('El rango de fechas no es válido.');
      setSessions([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    setLoadError(null);
    setError(null);
    try {
      const rangeStartIso = rangeStart.toISOString();
      const rangeEndIso = rangeEnd.toISOString();
      const { data: settings, error: settingsError } = await supabase
        .from('app_settings')
        .select('selected_location_id')
        .eq('id', 1)
        .maybeSingle();
      if (!isCurrent()) return;
      if (settingsError) throw settingsError;
      const selectedLocation = settings?.selected_location_id || null;
      setActiveLocationId(selectedLocation);

      if (!selectedLocation) {
        setSessions([]);
        setEmployees([]);
        setHistoricalEmployees([]);
        return;
      }

      const employeeIds = await supabaseService.getEmployeeIdsByLocation(selectedLocation);
      const { data: employeesData, error: employeesError } = employeeIds.length
        ? await supabase.from('employees').select('id, name').in('id', employeeIds)
        : { data: [], error: null };
      if (employeesError) throw employeesError;

      const pageSize = 500;
      const sessionsData: SessionRow[] = [];
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await supabase
          .from('sessions')
          .select('id, user_id, clock_in, clock_out, location_id')
          .lte('clock_in', rangeEndIso)
          .or(`clock_out.gte.${rangeStartIso},clock_out.is.null`)
          .eq('location_id', selectedLocation)
          .order('clock_in', { ascending: false })
          .order('id', { ascending: false })
          .range(offset, offset + pageSize - 1);
        if (error) throw error;
        if (!isCurrent()) return;
        sessionsData.push(...(data || []));
        if (!data || data.length < pageSize) break;
      }

      const assignedIds = new Set(employeeIds);
      const historicalIds = [...new Set(sessionsData.map(session => session.user_id))]
        .filter(id => !assignedIds.has(id));
      const historical: EmployeeRow[] = [];
      for (let offset = 0; offset < historicalIds.length; offset += 100) {
        const { data, error } = await supabase.from('employees').select('id, name')
          .in('id', historicalIds.slice(offset, offset + 100));
        if (error) throw error;
        historical.push(...(data || []));
      }

      if (!isCurrent()) return;
      setHistoricalEmployees(historical);
      setEmployees(employeesData || []);
      const mapped = sessionsData.map((session: SessionRow) => ({
        ...session,
        clockInLocal: toLocalInput(session.clock_in),
        clockOutLocal: toLocalInput(session.clock_out)
      }));
      setSessions(mapped);
    } catch (err) {
      console.error('Error loading sessions:', err);
      if (isCurrent()) {
        setSessions([]);
        setLoadError('No se pudieron cargar los fichajes.');
      }
    } finally {
      if (isCurrent()) setLoading(false);
    }
  };

  useEffect(() => {
    let current = true;
    fetchData(() => current);
    return () => { current = false; };
  }, [startDate, endDate]);

  const applySavedSession = (session: SessionRow) => {
    const rangeStart = new Date(`${startDate}T00:00:00`);
    const rangeEnd = new Date(`${endDate}T23:59:59.999`);
    const inRange = new Date(session.clock_in) <= rangeEnd &&
      (!session.clock_out || new Date(session.clock_out) >= rangeStart);
    setSessions(prev => {
      const next = prev.filter(item => item.id !== session.id);
      if (!inRange) return next;
      next.push({
        ...session,
        clockInLocal: toLocalInput(session.clock_in),
        clockOutLocal: toLocalInput(session.clock_out)
      });
      return next.sort((a, b) => Date.parse(b.clock_in) - Date.parse(a.clock_in) || b.id.localeCompare(a.id));
    });
  };

  const handleManualSave = async () => {
    if (busy || loadError || !activeLocationId) return;
    if (!manualUserId || !manualIn || !manualOut) {
      setError('Por favor rellena todos los campos para el fichaje manual.');
      return;
    }
    if (!(new Date(manualOut) > new Date(manualIn))) {
      setError('La salida debe ser posterior a la entrada.');
      return;
    }

    setManualSaving(true);
    setError(null);
    try {
      const clockIn = new Date(manualIn).toISOString();
      const clockOut = new Date(manualOut).toISOString();

      const newSession = await supabaseService.addManualSession({
        user_id: manualUserId,
        clock_in: clockIn,
        clock_out: clockOut,
        location_id: activeLocationId
      });

      applySavedSession(newSession);
      setShowManual(false);
      setManualUserId('');
    } catch (err) {
      console.error('Error saving manual session:', err);
      setError('No se pudo guardar el fichaje manual.');
    } finally {
      setManualSaving(false);
    }
  };

  const handleSave = async (sessionId: string) => {
    if (busy) return;
    const target = sessions.find((item) => item.id === sessionId);
    if (!target) return;
    const entry = target.clockInLocal === toLocalInput(target.clock_in) ? target.clock_in : target.clockInLocal;
    const exit = target.clockOutLocal === toLocalInput(target.clock_out) ? target.clock_out : target.clockOutLocal || null;
    if (!entry || !Number.isFinite(Date.parse(entry)) || (exit && !(new Date(exit) > new Date(entry)))) {
      setError('Introduce una entrada válida y, si hay salida, que sea posterior a la entrada.');
      return;
    }
    setError(null);
    setSessions((prev) =>
      prev.map((item) => (item.id === sessionId ? { ...item, saving: true } : item))
    );
    try {
      const clockIn = new Date(entry).toISOString();
      const clockOut = exit ? new Date(exit).toISOString() : null;
      const status = clockOut ? 'closed' : 'open';
      const { data, error } = await supabase
        .from('sessions')
        .update({
          clock_in: clockIn,
          clock_out: clockOut,
          status
        })
        .eq('id', sessionId)
        .select('id, user_id, clock_in, clock_out, location_id')
        .single();
      if (error) throw error;
      applySavedSession(data);
    } catch (err) {
      console.error('Error updating session:', err);
      setError('No se pudo guardar el fichaje.');
    } finally {
      setSessions((prev) =>
        prev.map((item) => (item.id === sessionId ? { ...item, saving: false } : item))
      );
    }
  };

  const handleDelete = async (sessionId: string) => {
    if (busy) return;
    if (!confirm('Eliminar este fichaje?')) return;
    setError(null);
    setSessions((prev) =>
      prev.map((item) => (item.id === sessionId ? { ...item, saving: true } : item))
    );
    try {
      const { error } = await supabase
        .from('sessions')
        .delete()
        .eq('id', sessionId)
        .select('id')
        .single();
      if (error) throw error;
      setSessions((prev) => prev.filter((item) => item.id !== sessionId));
    } catch (err) {
      console.error('Error deleting session:', err);
      setError('No se pudo eliminar el fichaje.');
    } finally {
      setSessions((prev) =>
        prev.map((item) => (item.id === sessionId ? { ...item, saving: false } : item))
      );
    }
  };

  return (
    <div className="bg-background-light dark:bg-background-dark text-[#171412] dark:text-white font-display min-h-screen pb-32 max-w-md mx-auto">
      <div className="flex items-center px-6 py-6 justify-between sticky top-0 bg-background-light/90 dark:bg-background-dark/90 backdrop-blur-md z-20">
        <h2 className="text-2xl font-black">Fichajes</h2>
        <div className="flex gap-2">
          <button
            onClick={() => setShowManual(!showManual)}
            className={`flex size-10 items-center justify-center rounded-full border shadow-sm transition-colors ${showManual ? 'bg-primary text-white border-primary' : 'bg-white text-text-main border-gray-100'}`}
          >
            <span className="material-symbols-outlined">{showManual ? 'close' : 'add'}</span>
          </button>
          <button onClick={() => navigate('/admin')} className="flex size-10 items-center justify-center rounded-full bg-white border border-gray-100 shadow-sm text-text-main">
            <span className="material-symbols-outlined">arrow_back</span>
          </button>
        </div>
      </div>

      <div className="px-6 space-y-6 animate-appear">
        {showManual && (
          <div className="bg-white dark:bg-surface-dark p-6 rounded-3xl shadow-xl border-2 border-primary/20 space-y-4 animate-in fade-in zoom-in duration-300">
            <h3 className="text-lg font-black flex items-center gap-2">
              <span className="material-symbols-outlined text-primary">person_add</span>
              Fichaje Manual
            </h3>

            <div className="space-y-3">
              <div className="flex flex-col">
                <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2 pl-1">Seleccionar Empleado</span>
                <select
                  value={manualUserId}
                  onChange={(e) => setManualUserId(e.target.value)}
                  className="w-full h-12 px-4 rounded-2xl bg-gray-50 dark:bg-black/20 border border-gray-100 font-bold"
                >
                  <option value="">Selecciona un empleado...</option>
                  {employees.map(emp => (
                    <option key={emp.id} value={emp.id}>{emp.name}</option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col">
                <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2 pl-1">Hora de Entrada</span>
                <input
                  type="datetime-local"
                  value={manualIn}
                  onChange={(e) => setManualIn(e.target.value)}
                  className="w-full h-12 px-4 rounded-2xl bg-gray-50 dark:bg-black/20 border border-gray-100 font-bold"
                />
              </div>

              <div className="flex flex-col">
                <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2 pl-1">Hora de Salida</span>
                <input
                  type="datetime-local"
                  value={manualOut}
                  onChange={(e) => setManualOut(e.target.value)}
                  className="w-full h-12 px-4 rounded-2xl bg-gray-50 dark:bg-black/20 border border-gray-100 font-bold"
                />
              </div>

              <button
                onClick={handleManualSave}
                disabled={busy || !!loadError || !activeLocationId}
                className="w-full h-14 bg-primary text-white rounded-2xl font-black text-sm uppercase tracking-widest shadow-lg shadow-primary/20 active:scale-95 transition-all disabled:opacity-50"
              >
                {manualSaving ? 'Guardando...' : 'Crear Fichaje'}
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex flex-col min-w-0">
            <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2 pl-1">Desde</span>
            <input
              type="date"
              disabled={saving || exporting}
              value={startDate}
              onChange={(e) => {
                setLoading(true);
                setStartDate(e.target.value);
              }}
              className="w-full h-12 px-4 rounded-2xl bg-white dark:bg-surface-dark border border-gray-100 shadow-sm font-bold"
            />
          </div>
          <div className="flex flex-col min-w-0">
            <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2 pl-1">Hasta</span>
            <input
              type="date"
              disabled={saving || exporting}
              value={endDate}
              onChange={(e) => {
                setLoading(true);
                setEndDate(e.target.value);
              }}
              className="w-full h-12 px-4 rounded-2xl bg-white dark:bg-surface-dark border border-gray-100 shadow-sm font-bold"
            />
          </div>
        </div>

        {/* Employee filter */}
        <div className="flex flex-col mt-4">
          <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2 pl-1">Filtrar por Trabajador</span>
          <select
            value={selectedEmployeeId}
            disabled={exporting}
            onChange={(e) => setSelectedEmployeeId(e.target.value)}
            className="w-full h-12 px-4 rounded-2xl bg-white dark:bg-surface-dark border border-gray-100 shadow-sm font-bold"
          >
            <option value="">Todos los empleados</option>
            {employees.map(emp => (
              <option key={emp.id} value={emp.id}>{emp.name}</option>
            ))}
          </select>
        </div>

        {/* PDF Export button */}
        <button
          onClick={handleExportPdf}
          disabled={busy || !!loadError || !activeLocationId || !startDate || !endDate}
          className="w-full h-14 mt-4 bg-stone-800 dark:bg-stone-700 text-white rounded-2xl font-black text-sm uppercase tracking-widest shadow-lg active:scale-95 transition-all disabled:opacity-50 flex items-center justify-center gap-2"
        >
          <span className="material-symbols-outlined text-xl">picture_as_pdf</span>
          {loading ? 'Cargando...' : 'Descargar PDF'}
        </button>

        {activeLocationId === null && (
          <div className="p-4 bg-amber-50 border border-amber-100 rounded-2xl text-amber-700 text-sm font-bold">
            Selecciona un local activo en el panel de administrador.
          </div>
        )}

        {(loadError || error) && (
          <div className="p-4 bg-red-50 border border-red-100 rounded-2xl text-red-600 text-sm font-bold">
            {loadError || error}
          </div>
        )}

        {loading ? (
          <div className="flex flex-col items-center py-20 gap-4 opacity-50">
            <div className="w-8 h-8 border-4 border-primary border-t-transparent rounded-full animate-spin"></div>
            <p className="font-bold uppercase tracking-widest text-[10px]">Cargando fichajes...</p>
          </div>
        ) : filteredSessions.length === 0 ? (
          <div className="text-center py-20 bg-white dark:bg-surface-dark rounded-[2.5rem] border border-dashed border-gray-200">
            <span className="material-symbols-outlined text-4xl text-gray-300 mb-2">event_busy</span>
            <p className="text-gray-400 font-bold text-sm uppercase">No hay fichajes en el rango</p>
          </div>
        ) : (
          filteredSessions.map((session) => {
            const employee = employeeMap.get(session.user_id);
            return (
              <div key={session.id} className="bg-white dark:bg-surface-dark p-4 rounded-3xl shadow-card border border-gray-50 dark:border-gray-800 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="font-black text-lg">{employee?.name || 'Sin nombre'}</p>
                    <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">ID {session.user_id.slice(0, 8)}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => handleSave(session.id)}
                      disabled={busy}
                      className="text-primary font-black text-xs uppercase tracking-widest disabled:opacity-50"
                    >
                      {session.saving ? 'Guardando...' : 'Guardar'}
                    </button>
                    <button
                      onClick={() => handleDelete(session.id)}
                      disabled={busy}
                      className="text-red-500 font-black text-xs uppercase tracking-widest disabled:opacity-50"
                    >
                      Eliminar
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-3">
                  <div className="flex flex-col">
                    <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2 pl-1">Entrada</span>
                    <input
                      type="datetime-local"
                      disabled={saving}
                      value={session.clockInLocal}
                      onChange={(e) =>
                        setSessions((prev) =>
                          prev.map((item) => (item.id === session.id ? { ...item, clockInLocal: e.target.value } : item))
                        )
                      }
                      className="w-full h-12 px-4 rounded-2xl bg-gray-50 dark:bg-black/20 border border-gray-100 shadow-sm font-bold"
                    />
                  </div>
                  <div className="flex flex-col">
                    <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2 pl-1">Salida</span>
                    <input
                      type="datetime-local"
                      disabled={saving}
                      value={session.clockOutLocal}
                      onChange={(e) =>
                        setSessions((prev) =>
                          prev.map((item) => (item.id === session.id ? { ...item, clockOutLocal: e.target.value } : item))
                        )
                      }
                      className="w-full h-12 px-4 rounded-2xl bg-gray-50 dark:bg-black/20 border border-gray-100 shadow-sm font-bold"
                    />
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

export default AdminSessions;
