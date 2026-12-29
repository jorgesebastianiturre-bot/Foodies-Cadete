import { useState, useEffect, useRef } from "react";
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  "https://aauifejcgrmkobemhkbx.supabase.co",
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFhdWlmZWpjZ3Jta29iZW1oa2J4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU2MDAyMzAsImV4cCI6MjA5MTE3NjIzMH0.Ehhj2YK11CkzefbuZQt2vGfcExj8Q5NUdBBmikO9Llg"
);

const WA_NUM = import.meta.env.VITE_WA_NUMBER || "5493814092807";

const C = {
  bg:"#0d0d0d", card:"#161616", border:"#252525",
  accent:"#f97316", text:"#f0f0f0", muted:"#737373",
  success:"#22c55e", danger:"#ef4444", warn:"#eab308", info:"#60a5fa", input:"#1f1f1f",
};

const gid = () => Math.random().toString(36).substr(2,9);
// Fecha en hora LOCAL del celular (antes usaba UTC y desde las 21:00 caía en el día siguiente)
const fechaLocal = (d=new Date()) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
// Turno y fecha "de negocio" calculados por reloj: de madrugada (antes de las 6) todavía es el turno noche del día anterior
const turnoPorReloj = () => {
  const d = new Date(), h = d.getHours();
  if (h < 6) { const ayer = new Date(d); ayer.setDate(ayer.getDate()-1); return { fecha: fechaLocal(ayer), turno: "Noche" }; }
  return { fecha: fechaLocal(d), turno: h < 18 ? "Mañana" : "Noche" };
};
// El turno que abrió el vendedor en Foodies manda: así el cadete queda en el mismo turno y fecha que ve el local.
const turnoDelLocal = async () => {
  try {
    const { data } = await supabase.from("configuracion").select("valor,activo").eq("id","turno_activo").maybeSingle();
    if (data?.valor) {
      const ta = JSON.parse(data.valor);
      if (ta?.turno && ta?.fecha) return { fecha: ta.fecha, turno: ta.turno, abierto: true };
    }
  } catch {}
  return { ...turnoPorReloj(), abierto: false };
};
const fmt = n => `$${Number(n||0).toLocaleString("es-AR")}`;
const fmtHora = ts => ts ? new Date(ts).toLocaleTimeString("es-AR",{hour:"2-digit",minute:"2-digit"}) : "--:--";
const minutos = (desde, hasta) => {
  if (!desde || !hasta) return null;
  return Math.round((new Date(hasta) - new Date(desde)) / 60000);
};

// Guardar datos offline en localStorage
const LOCAL_KEY = "foodies_cadete_pendientes";
const getPendientes = () => { try { return JSON.parse(localStorage.getItem(LOCAL_KEY)||"[]"); } catch { return []; } };
const setPendientes = d => { try { localStorage.setItem(LOCAL_KEY, JSON.stringify(d)); } catch {} };

// ── BANDEJA DE SALIDA: todo lo que el cadete hace se guarda primero en el celu y se envía apenas hay señal ──
const OUTBOX_KEY = "foodies_cadete_outbox";
const getOutbox = () => { try { return JSON.parse(localStorage.getItem(OUTBOX_KEY)||"[]"); } catch { return []; } };
const setOutbox = d => { try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(d)); return true; } catch { return false; } };
let flushing = false;
const flush = async () => {
  if (flushing) return;
  flushing = true;
  try {
    const box = getOutbox();
    if (!box.length) return;
    const resto = [];
    let corte = false;
    for (const op of box) {
      if (corte) { resto.push(op); continue; }
      try {
        const r = op.op === "insert"
          ? await supabase.from(op.tabla).insert(op.datos)
          : await supabase.from(op.tabla).update(op.datos).eq("id", op.id);
        if (r.error) {
          if (r.error.code === "23505") continue; // ya estaba guardado
          if (/fetch|network|load failed/i.test(r.error.message||"")) { corte = true; resto.push(op); }
          else { op.intentos = (op.intentos||0) + 1; if (op.intentos < 30) resto.push(op); }
        }
      } catch { corte = true; resto.push(op); }
    }
    // lo que se agregó mientras se enviaba no se pierde
    const actual = getOutbox();
    const idsEnviados = new Set(box.map(o=>o.qid));
    const nuevos = actual.filter(o => !idsEnviados.has(o.qid));
    setOutbox([...resto, ...nuevos]);
  } finally {
    flushing = false;
    try { window.dispatchEvent(new Event("outbox")); } catch {}
  }
};
const enviar = (tabla, op, id, datos) => {
  const item = { qid: gid(), tabla, op, id, datos };
  let ok = setOutbox([...getOutbox(), item]);
  if (!ok) { // memoria llena: se guarda sin fotos antes que perder la entrega
    const sinFotos = { ...item, datos: { ...datos, foto_salida: undefined, foto_entrega: undefined, foto_url: undefined } };
    setOutbox([...getOutbox(), sinFotos]);
  }
  try { window.dispatchEvent(new Event("outbox")); } catch {}
  flush();
};
// Muestra lo pendiente de enviar encima de lo que viene del servidor
const aplicarOutbox = (tabla, filas, filtro) => {
  let out = [...(filas||[])];
  for (const o of getOutbox().filter(x => x.tabla === tabla)) {
    if (o.op === "insert") { if (filtro(o.datos) && !out.some(r => r.id === o.datos.id)) out.unshift(o.datos); }
    else out = out.map(r => r.id === o.id ? { ...r, ...o.datos } : r);
  }
  return out;
};
// Achica la foto (la cámara del celu saca 4-8 MB) para que entre en la memoria y viaje rápido
const comprimirFoto = (file) => new Promise((res) => {
  const reader = new FileReader();
  reader.onload = ev => {
    const img = new Image();
    img.onload = () => {
      const max = 900, k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      res(c.toDataURL("image/jpeg", 0.6));
    };
    img.onerror = () => res(ev.target.result);
    img.src = ev.target.result;
  };
  reader.onerror = () => res(null);
  reader.readAsDataURL(file);
});
const LOCAL_TURNO = "foodies_cadete_turno";
const getTurnoLocal = () => { try { return JSON.parse(localStorage.getItem(LOCAL_TURNO)||"null"); } catch { return null; } };
const setTurnoLocal = d => { try { localStorage.setItem(LOCAL_TURNO, JSON.stringify(d)); } catch {} };
const clearTurnoLocal = () => { try { localStorage.removeItem(LOCAL_TURNO); } catch {} };
const LOCAL_REND = "foodies_cadete_rend_";
const getRendLocal = id => { try { return JSON.parse(localStorage.getItem(LOCAL_REND+id)||"[]"); } catch { return []; } };
const setRendLocal = (id, d) => { try { localStorage.setItem(LOCAL_REND+id, JSON.stringify(d.map(r=>({...r, foto_salida:undefined, foto_entrega:undefined})))); } catch {} };

const LOCAL_SESSION = "foodies_cadete_session";
const getSession = () => { try { return JSON.parse(localStorage.getItem(LOCAL_SESSION)||"null"); } catch { return null; } };
const setSession = d => { try { localStorage.setItem(LOCAL_SESSION, JSON.stringify(d)); } catch {} };
const clearSession = () => { try { localStorage.removeItem(LOCAL_SESSION); } catch {} };

// ── ESTILOS BASE ──
const S = {
  page: { minHeight:"100vh", background:C.bg, color:C.text, fontFamily:"system-ui,sans-serif", fontSize:15,
    paddingTop:"env(safe-area-inset-top,0px)", paddingBottom:"env(safe-area-inset-bottom,16px)" },
  center: { display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", minHeight:"100vh", padding:"24px" },
  card: { background:C.card, border:`1px solid ${C.border}`, borderRadius:16, padding:20, marginBottom:14, width:"100%" },
  btn: (v="primary",big) => ({
    width:"100%", padding:big?"18px 0":"13px 0", borderRadius:12, border:"none", cursor:"pointer",
    fontWeight:800, fontSize:big?17:14, letterSpacing:"0.3px",
    background: v==="primary"?C.accent : v==="success"?"#15803d" : v==="danger"?C.danger : v==="warn"?"#ca8a04" : "#2a2a2a",
    color:"#fff", marginBottom:10,
  }),
  input: { width:"100%", padding:"13px 14px", borderRadius:10, border:`1px solid ${C.border}`,
    background:C.input, color:C.text, fontSize:15, outline:"none", boxSizing:"border-box", marginBottom:12 },
  label: { fontSize:11, color:C.muted, marginBottom:5, fontWeight:700, textTransform:"uppercase", letterSpacing:"0.8px" },
  badge: (v) => ({ display:"inline-block", padding:"3px 10px", borderRadius:999, fontSize:11, fontWeight:700,
    background: v==="entregado"?"#14532d" : v==="en_camino"?"#1e3a5f" : v==="pendiente"?"#7c2d12" : "#2a2a2a",
    color: v==="entregado"?C.success : v==="en_camino"?C.info : v==="pendiente"?"#fb923c" : C.muted }),
  header: { background:"#111", borderBottom:`2px solid ${C.accent}`, padding:"14px 18px",
    display:"flex", alignItems:"center", justifyContent:"space-between",
    paddingTop:"calc(env(safe-area-inset-top,0px) + 14px)" },
};

// ══════════════════════════════════════════
// PANTALLA LOGIN
// ══════════════════════════════════════════
function LoginScreen({ onLogin }) {
  const [nombre, setNombre] = useState("");
  const [pass, setPass] = useState("");
  const [error, setError] = useState("");
  const [cargando, setCargando] = useState(false);
  const [verPass, setVerPass] = useState(false);

  const handleLogin = async () => {
    if (!nombre.trim()) return setError("Ingresá tu nombre");
    setCargando(true);
    setError("");
    try {
      const { data, error: err } = await supabase
        .from("empleados")
        .select("id,nombre,usuario,rol,activo")
        .ilike("usuario", nombre.trim().replace(/[\\%_]/g, "\\$&"))
        .eq("rol", "Cadete")
        .eq("activo", true);
      if (err) {
        console.error("Login error:", err);
        setError("Error de conexión: " + err.message);
      } else if (!data || data.length === 0) {
        setError("Usuario o contraseña incorrectos");
      } else {
        // verificar password del lado cliente
        const emp = data[0];
        const { data: empFull } = await supabase
          .from("empleados")
          .select("password")
          .eq("id", emp.id)
          .single();
        if (!empFull || empFull.password?.toLowerCase() !== pass.trim().toLowerCase()) {
          setError("Usuario o contraseña incorrectos");
        } else {
          const session = { id: emp.id, nombre: emp.nombre, usuario: emp.usuario };
          setSession(session);
          onLogin(session);
        }
      }
    } catch(e) {
      console.error("Login catch:", e);
      setError("Sin conexión — verificá tu internet");
    }
    setCargando(false);
  };

  return (
    <div style={S.center}>
      <div style={{ textAlign:"center", marginBottom:32 }}>
        <div style={{ fontSize:48, marginBottom:8 }}>🛵</div>
        <div style={{ fontSize:26, fontWeight:800, color:C.accent }}>Foodies</div>
        <div style={{ fontSize:12, color:C.muted, letterSpacing:"2px", textTransform:"uppercase" }}>Cadetes</div>
      </div>
      <div style={{ width:"100%", maxWidth:340 }}>
        <div style={S.label}>Tu nombre</div>
        <input style={S.input} placeholder="agustin / yoel / mauricio"
          value={nombre} onChange={e=>setNombre(e.target.value)}
          onKeyDown={e=>e.key==="Enter"&&handleLogin()} autoCapitalize="off" autoCorrect="off" />
        <div style={S.label}>Contraseña</div>
        <div style={{ position:"relative", marginBottom:12 }}>
          <input style={{...S.input, marginBottom:0, paddingRight:44}} type={verPass?"text":"password"} placeholder="••••••••"
            value={pass} onChange={e=>setPass(e.target.value)}
            onKeyDown={e=>e.key==="Enter"&&handleLogin()} />
          <button onClick={()=>setVerPass(v=>!v)} type="button"
            style={{ position:"absolute", right:12, top:"50%", transform:"translateY(-50%)",
              background:"none", border:"none", cursor:"pointer", color:C.muted, fontSize:18, padding:0 }}>
            {verPass ? "🙈" : "👁️"}
          </button>
        </div>
        {error && <div style={{ color:C.danger, fontSize:13, marginBottom:12, textAlign:"center" }}>{error}</div>}
        <button style={S.btn("primary",true)} onClick={handleLogin} disabled={cargando}>
          {cargando ? "Verificando..." : "Ingresar"}
        </button>
      </div>
    </div>
  );
}

// ══════════════════════════════════════════
// PANTALLA FICHADA (esperando habilitación)
// ══════════════════════════════════════════
function FichadaScreen({ cadete, onFichado, inicial }) {
  const [estado, setEstado] = useState(inicial ? "esperando" : "idle"); // idle | fichando | esperando | habilitado
  const [turnoId, setTurnoId] = useState(inicial ? inicial.id : null);
  const [fichada, setFichada] = useState(inicial || null);
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => { const a=()=>setOnline(true), b=()=>setOnline(false); window.addEventListener("online",a); window.addEventListener("offline",b); return ()=>{window.removeEventListener("online",a);window.removeEventListener("offline",b);}; }, []);
  const [cargando, setCargando] = useState(false);
  const [horaLlegada, setHoraLlegada] = useState(inicial ? inicial.hora_llegada : null);
  const [errorFichar, setErrorFichar] = useState("");

  // Ver si ya tiene una fichada abierta (últimas 20 horas, sin importar la fecha de negocio)
  useEffect(() => {
    const checkTurno = async () => {
      const desde = new Date(Date.now() - 20*3600*1000).toISOString();
      const { data } = await supabase
        .from("turnos_cadete")
        .select("*")
        .eq("empleado_id", cadete.id)
        .is("hora_cierre", null)
        .gte("hora_llegada", desde)
        .order("hora_llegada", { ascending:false })
        .limit(1)
        .maybeSingle();
      if (data) {
        setTurnoId(data.id);
        if (data.estado === "habilitado") { onFichado(data); }
        else { setEstado("esperando"); setHoraLlegada(data.hora_llegada); }
      }
    };
    checkTurno();
  }, []); // eslint-disable-line

  // Mientras espera: revisa cada 5s si lo habilitaron y alinea fecha/turno con el turno abierto en el local
  useEffect(() => {
    if (!turnoId) return;
    const tick = async () => {
      flush();
      let data = null;
      try { ({ data } = await supabase.from("turnos_cadete").select("*").eq("id", turnoId).maybeSingle()); } catch {}
      if (!data) return;
      if (data.estado === "habilitado") { onFichado(data); return; }
      if (data.estado === "bloqueado" || data.hora_cierre) { clearTurnoLocal(); setFichada(null); setTurnoId(null); setEstado("idle"); return; }
      const loc = await turnoDelLocal();
      if (loc.abierto && (loc.fecha !== data.fecha || loc.turno !== data.turno)) {
        await supabase.from("turnos_cadete").update({ fecha: loc.fecha, turno: loc.turno }).eq("id", turnoId).eq("estado","esperando");
      }
    };
    tick();
    const interval = setInterval(tick, 5000);
    return () => clearInterval(interval);
  }, [turnoId]); // eslint-disable-line

  const fichar = async () => {
    setCargando(true);
    setErrorFichar("");
    const { fecha, turno } = await turnoDelLocal();
    const llegada = new Date().toISOString();
    const reg = { id: gid(), empleado_id: cadete.id, nombre_cadete: cadete.nombre,
      fecha, turno, estado: "esperando", hora_llegada: llegada };
    enviar("turnos_cadete", "insert", reg.id, reg); // se guarda en el celu y se envía apenas hay señal
    setTurnoLocal(reg);
    setFichada(reg);
    setHoraLlegada(llegada);
    setTurnoId(reg.id);
    setEstado("esperando");
    setCargando(false);
  };

  if (estado === "esperando") return (
    <div style={S.center}>
      <div style={{ textAlign:"center" }}>
        <div style={{ fontSize:48, marginBottom:16 }}>⏳</div>
        <div style={{ fontSize:18, fontWeight:800, color:C.text, marginBottom:8 }}>Fichada registrada</div>
        <div style={{ fontSize:14, color:C.muted, marginBottom:24 }}>
          Esperá que el vendedor te habilite para empezar
        </div>
        <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:12, padding:16, marginBottom:20 }}>
          <div style={{ fontSize:12, color:C.muted }}>Hora de llegada</div>
          <div style={{ fontSize:20, fontWeight:800, color:C.accent }}>{fmtHora(horaLlegada)}</div>
        </div>
        <div style={{ fontSize:12, color:C.muted }}>Actualizando automáticamente...</div>
        {(!online || getOutbox().some(o => o.tabla==="turnos_cadete" && o.id===turnoId)) && fichada && (
          <div style={{ marginTop:20 }}>
            <div style={{ fontSize:12, color:C.danger, marginBottom:8 }}>📵 Sin señal: tu llegada queda guardada y se avisa sola al local cuando vuelva.</div>
            <button style={S.btn("warn")} onClick={() => onFichado({ ...fichada, estado:"habilitado", _local:true })}>
              Empezar a trabajar sin conexión
            </button>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div style={S.center}>
      <div style={{ textAlign:"center", marginBottom:32 }}>
        <div style={{ fontSize:48, marginBottom:8 }}>👋</div>
        <div style={{ fontSize:20, fontWeight:800, color:C.text }}>Hola, {cadete.nombre}</div>
        <div style={{ fontSize:13, color:C.muted, marginTop:4 }}>
          {new Date().toLocaleDateString("es-AR",{weekday:"long",day:"numeric",month:"long"})}
        </div>
      </div>
      <div style={{ width:"100%", maxWidth:340 }}>
        <button style={S.btn("primary",true)} onClick={fichar} disabled={cargando}>
          {cargando ? "Registrando..." : "📍 Fichar ingreso"}
        </button>
        {errorFichar && <div style={{ color:C.danger, fontSize:13, textAlign:"center" }}>{errorFichar}</div>}
      </div>
    </div>
  );
}

// ══════════════════════════════════════════
// PANTALLA PRINCIPAL DEL CADETE
// ══════════════════════════════════════════
function MainScreen({ cadete, turno, onCerrar }) {
  const [vista, setVista] = useState("home"); // home | nueva | detalle
  const [rendiciones, setRendiciones] = useState([]);
  const [rendSelec, setRendSelec] = useState(null);

  useEffect(() => { cargarRendiciones(); }, []);
  useEffect(() => {
    const refrescar = () => cargarRendiciones();
    window.addEventListener("outbox", refrescar);
    const iv = setInterval(() => { if (navigator.onLine) cargarRendiciones(); }, 20000);
    return () => { window.removeEventListener("outbox", refrescar); clearInterval(iv); };
  }, []); // eslint-disable-line

  const cargarRendiciones = async () => {
    let data = null;
    try {
      const r = await supabase.from("rendiciones_cadete").select("*").eq("turno_cadete_id", turno.id).order("created_at", { ascending:false });
      data = r.data;
    } catch {}
    setRendiciones(prev => {
      const base = data || (prev.length ? prev : getRendLocal(turno.id));
      const out = aplicarOutbox("rendiciones_cadete", base, d => d.turno_cadete_id === turno.id);
      if (data) setRendLocal(turno.id, data);
      return out;
    });
  };

  const totalEfectivo = rendiciones.filter(r=>r.estado==="entregado").reduce((s,r)=>s+Number(r.monto_efectivo||0),0);
  const totalTransfer = rendiciones.filter(r=>r.estado==="entregado").reduce((s,r)=>s+Number(r.monto_transferencia||0),0);
  const enCamino = rendiciones.filter(r=>r.estado==="en_camino");
  const entregadas = rendiciones.filter(r=>r.estado==="entregado");
  const pendientes = rendiciones.filter(r=>r.estado==="pendiente");

  const cerrarTurno = async () => {
    if (enCamino.length > 0) {
      alert(`Tenés ${enCamino.length} comanda(s) sin confirmar entrega. Confirmalas primero.`);
      return;
    }
    if (!confirm(`¿Cerrar turno?\n\nEfectivo a rendir: ${fmt(totalEfectivo)}\nTransferencias: ${fmt(totalTransfer)}`)) return;
    enviar("turnos_cadete", "update", turno.id, { hora_cierre: new Date().toISOString(), estado:"cerrado" });
    onCerrar();
  };

  if (vista === "nueva") return <NuevaEntrega cadete={cadete} turno={turno} onGuardar={() => { cargarRendiciones(); setVista("home"); }} onVolver={()=>setVista("home")} />;
  if (vista === "detalle" && rendSelec) return <DetalleEntrega rend={rendSelec} onVolver={()=>{ setVista("home"); setRendSelec(null); }} onActualizar={cargarRendiciones} />;

  return (
    <div style={S.page}>
      {/* Header */}
      <div style={S.header}>
        <div>
          <div style={{ fontSize:16, fontWeight:800, color:C.accent }}>🛵 {cadete.nombre}</div>
          <div style={{ fontSize:11, color:C.muted }}>Turno {turno.turno} · {fmtHora(turno.hora_habilitacion||turno.hora_llegada)}</div>
        </div>
        <div style={{ display:"flex", gap:8, alignItems:"center" }}>
          <EstadoRed />
        </div>
      </div>

      <div style={{ padding:"16px 16px 0" }}>
        {/* Resumen */}
        <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr 1fr", gap:10, marginBottom:16 }}>
          <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:10, padding:"10px 12px", textAlign:"center" }}>
            <div style={{ fontSize:20, fontWeight:800, color:C.accent }}>{rendiciones.length}</div>
            <div style={{ fontSize:10, color:C.muted }}>Comandas</div>
          </div>
          <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:10, padding:"10px 12px", textAlign:"center" }}>
            <div style={{ fontSize:20, fontWeight:800, color:C.success }}>{fmt(totalEfectivo)}</div>
            <div style={{ fontSize:10, color:C.muted }}>Efectivo</div>
          </div>
          <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:10, padding:"10px 12px", textAlign:"center" }}>
            <div style={{ fontSize:20, fontWeight:800, color:C.info }}>{fmt(totalTransfer)}</div>
            <div style={{ fontSize:10, color:C.muted }}>Transfer</div>
          </div>
        </div>

        {/* Alerta en camino */}
        {enCamino.length > 0 && (
          <div style={{ background:"#1e3a5f", border:`1px solid ${C.info}44`, borderRadius:10, padding:"12px 14px", marginBottom:14 }}>
            <div style={{ fontWeight:800, color:C.info, marginBottom:6 }}>🚴 En camino ({enCamino.length})</div>
            {enCamino.map(r => (
              <div key={r.id} style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:4 }}>
                <span style={{ fontSize:13, color:C.text }}>Comanda #{r.comanda}</span>
                <button style={{ ...S.btn("success"), width:"auto", padding:"6px 14px", marginBottom:0, fontSize:12 }}
                  onClick={() => { setRendSelec(r); setVista("detalle"); }}>
                  Confirmar entrega
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Botón nueva comanda */}
        <button style={S.btn("primary",true)} onClick={()=>setVista("nueva")}>
          + Nueva comanda
        </button>

        {/* Lista de entregas */}
        {entregadas.length > 0 && (
          <div style={S.card}>
            <div style={{ fontSize:12, fontWeight:700, color:C.accent, marginBottom:12 }}>Entregadas hoy</div>
            {entregadas.map(r => (
              <div key={r.id} style={{ borderBottom:`1px solid ${C.border}`, paddingBottom:10, marginBottom:10 }}>
                <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:6 }}
                  onClick={() => { setRendSelec(r); setVista("detalle"); }}>
                  <div>
                    <div style={{ fontWeight:700, fontSize:14 }}>Comanda #{r.comanda}</div>
                    <div style={{ fontSize:11, color:C.muted }}>{fmtHora(r.hora_entrega)} · {r.cliente_nombre||"Sin cliente"}</div>
                  </div>
                  <div style={{ textAlign:"right" }}>
                    <div style={{ fontWeight:800, color:r.medio_pago==="Efectivo"?C.success:C.info }}>{fmt(r.monto)}</div>
                    <div style={{ fontSize:10, color:C.muted }}>{r.medio_pago}</div>
                  </div>
                </div>
                {/* Botón rendir efectivo */}
                {(r.medio_pago==="Efectivo" || r.medio_pago==="Mixto") && (
                  r.rendicion_estado==="rendido"
                    ? <div style={{ fontSize:11, color:C.success, fontWeight:700 }}>✅ Efectivo rendido {fmtHora(r.rendicion_hora)}{r.rendicion_confirmada_por ? ` · Confirmado por ${r.rendicion_confirmada_por}` : " · Pendiente confirmación"}</div>
                    : <button style={{ ...S.btn("warn"), padding:"8px 0", fontSize:12, marginBottom:0 }}
                        onClick={async()=>{
                          const montoEf = r.monto_efectivo || r.monto;
                          if(!confirm(`¿Rendiste $${Number(montoEf).toLocaleString("es-AR")} en efectivo de la comanda #${r.comanda}?`)) return;
                          const horaR = new Date().toISOString();
                          enviar("rendiciones_cadete", "update", r.id, { rendicion_estado:"rendido", rendicion_hora: horaR });
                          setRendiciones(prev => prev.map(x => x.id===r.id ? {...x, rendicion_estado:"rendido", rendicion_hora: horaR} : x));
                        }}>
                        💵 Rendir efectivo al vendedor
                      </button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Cerrar turno */}
        <button style={{ ...S.btn("danger"), marginTop:8 }} onClick={cerrarTurno}>
          Cerrar turno
        </button>
      </div>
    </div>
  );
}

// ══════════════════════════════════════════
// NUEVA ENTREGA
// ══════════════════════════════════════════
function NuevaEntrega({ cadete, turno, onGuardar, onVolver }) {
  const [comanda, setComanda] = useState("");
  const [monto, setMonto] = useState("");
  const [clienteNombre, setClienteNombre] = useState("");
  const [clienteDireccion, setClienteDireccion] = useState("");
  const [foto, setFoto] = useState(null); // base64
  const [gps, setGps] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [buscandoGps, setBuscandoGps] = useState(false);
  const fileRef = useRef();

  // Buscar GPS al abrir
  useEffect(() => {
    if (!navigator.geolocation) return;
    setBuscandoGps(true);
    navigator.geolocation.getCurrentPosition(
      pos => { setGps({ lat: pos.coords.latitude, lng: pos.coords.longitude }); setBuscandoGps(false); },
      () => setBuscandoGps(false),
      { timeout:8000, enableHighAccuracy:true }
    );
  }, []);

  // Buscar cliente por número de comanda
  useEffect(() => {
    if (!comanda || comanda.length < 5) return;
    const buscarCliente = async () => {
      try {
        const { data } = await supabase.from("facturas").select("cliente,cliente_id").eq("comanda", comanda).limit(1).maybeSingle();
        if (data?.cliente) setClienteNombre(data.cliente);
      } catch {}
    };
    buscarCliente();
  }, [comanda]);

  const tomarFoto = e => {
    const file = e.target.files[0];
    if (!file) return;
    comprimirFoto(file).then(d => setFoto(d));
  };

  const salir = async () => {
    if (!comanda.trim()) return alert("Ingresá el número de comanda");
    if (!monto.trim()) return alert("Ingresá el monto");
    setCargando(true);
    const reg = {
      id: gid(),
      turno_cadete_id: turno.id,
      empleado_id: cadete.id,
      nombre_cadete: cadete.nombre,
      comanda: comanda.trim(),
      fecha: turno.fecha,
      turno: turno.turno,
      monto: parseFloat(monto.replace(/\D/g,"")) || 0,
      cliente_nombre: clienteNombre || null,
      cliente_direccion: clienteDireccion || null,
      foto_salida: foto || null,
      gps_salida_lat: gps?.lat || null,
      gps_salida_lng: gps?.lng || null,
      hora_salida: new Date().toISOString(),
      estado: "en_camino",
      medio_pago: null,
    };
    // Se guarda en el celu y se envía apenas hay señal
    enviar("rendiciones_cadete", "insert", reg.id, reg);
    setCargando(false);
    onGuardar();
  };

  return (
    <div style={S.page}>
      <div style={S.header}>
        <button style={{ background:"none", border:"none", color:C.muted, fontSize:14, cursor:"pointer" }} onClick={onVolver}>← Volver</button>
        <div style={{ fontWeight:800, color:C.accent }}>Nueva comanda</div>
        <div style={{ width:60 }} />
      </div>
      <div style={{ padding:16 }}>
        <div style={S.label}>Número de comanda</div>
        <input style={S.input} type="number" placeholder="7973200" value={comanda} onChange={e=>setComanda(e.target.value)} />

        <div style={S.label}>Monto total</div>
        <input style={S.input} type="number" placeholder="25000" value={monto} onChange={e=>setMonto(e.target.value)} />

        <div style={S.label}>Cliente (opcional)</div>
        <input style={S.input} placeholder="Nombre del cliente" value={clienteNombre} onChange={e=>setClienteNombre(e.target.value)} />

        <div style={S.label}>Dirección (opcional)</div>
        <input style={S.input} placeholder="Dirección de entrega" value={clienteDireccion} onChange={e=>setClienteDireccion(e.target.value)} />

        {/* GPS */}
        <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:10, padding:"10px 14px", marginBottom:12 }}>
          {buscandoGps
            ? <div style={{ fontSize:12, color:C.warn }}>📍 Obteniendo ubicación...</div>
            : gps
              ? <div style={{ fontSize:12, color:C.success }}>📍 Ubicación registrada</div>
              : <div style={{ fontSize:12, color:C.muted }}>📍 Sin GPS disponible</div>
          }
        </div>

        {/* Foto */}
        <input ref={fileRef} type="file" accept="image/*" capture="environment" style={{ display:"none" }} onChange={tomarFoto} />
        {foto
          ? <div style={{ marginBottom:12, position:"relative" }}>
              <img src={foto} alt="foto comanda" style={{ width:"100%", borderRadius:10, maxHeight:200, objectFit:"cover" }} />
              <button style={{ position:"absolute", top:8, right:8, background:C.danger, border:"none", color:"#fff", borderRadius:8, padding:"4px 10px", fontSize:12, cursor:"pointer" }}
                onClick={()=>setFoto(null)}>✕</button>
            </div>
          : <button style={{ ...S.btn("ghost"), background:C.card, border:`1px dashed ${C.border}`, color:C.muted, marginBottom:12 }}
              onClick={()=>fileRef.current.click()}>
              📷 Sacar foto de la comanda
            </button>
        }

        <button style={S.btn("primary",true)} onClick={salir} disabled={cargando}>
          {cargando ? "Registrando..." : "🛵 Salir a entregar"}
        </button>
      </div>
    </div>
  );
}

// ══════════════════════════════════════════
// DETALLE / CONFIRMAR ENTREGA
// ══════════════════════════════════════════
function DetalleEntrega({ rend, onVolver, onActualizar }) {
  const [medioPago, setMedioPago] = useState(null);
  const [fotoEntrega, setFotoEntrega] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [mixtoEfectivo, setMixtoEfectivo] = useState("");
  const [mixtoTransfer, setMixtoTransfer] = useState("");
  const [corrigiendoPago, setCorrigiendoPago] = useState(false);
  const [nuevoPago, setNuevoPago] = useState(null);
  const [nuevoMixEf, setNuevoMixEf] = useState("");
  const [nuevoMixTr, setNuevoMixTr] = useState("");
  const fileRef = useRef();

  const tiempoEntrega = rend.hora_salida && rend.hora_entrega
    ? minutos(rend.hora_salida, rend.hora_entrega)
    : null;

  const confirmarEntrega = async (pago) => {
    if (!pago) return alert("Seleccioná el medio de pago");
    if (pago === "Mixto") {
      const ef = parseFloat(mixtoEfectivo) || 0;
      const tr = parseFloat(mixtoTransfer) || 0;
      if (ef <= 0 || tr <= 0) return alert("Ingresá los montos de efectivo y transferencia");
    }
    setCargando(true);
    const ahora = new Date().toISOString();

    // GPS al entregar
    let gpsEntrega = null;
    if (navigator.geolocation) {
      await new Promise(res => navigator.geolocation.getCurrentPosition(
        pos => { gpsEntrega = { lat: pos.coords.latitude, lng: pos.coords.longitude }; res(); },
        () => res(), { timeout:5000 }
      ));
    }

    const ef = pago==="Mixto" ? parseFloat(mixtoEfectivo)||0 : pago==="Efectivo" ? rend.monto : 0;
    const tr = pago==="Mixto" ? parseFloat(mixtoTransfer)||0 : pago==="Transferencia" ? rend.monto : 0;

    const update = {
      medio_pago: pago,
      monto_efectivo: ef || null,
      monto_transferencia: tr || null,
      estado: "entregado",
      hora_entrega: ahora,
      gps_entrega_lat: gpsEntrega?.lat || null,
      gps_entrega_lng: gpsEntrega?.lng || null,
      foto_entrega: fotoEntrega || null,
      whatsapp_enviado: false,
    };

    // Se guarda en el celu y se envía apenas hay señal; Foodies avisa a la vendedora apenas llega
    enviar("rendiciones_cadete", "update", rend.id, update);

    // WhatsApp al local
    const mins = tiempoEntrega || minutos(rend.hora_salida, ahora);
    const pagoTxt = pago==="Mixto"
      ? `Efectivo $${Number(ef).toLocaleString("es-AR")} + Transferencia $${Number(tr).toLocaleString("es-AR")}`
      : `${pago}: ${fmt(rend.monto)}`;
    const msg = `🛵 *Comanda #${rend.comanda} entregada*\n👤 Cadete: ${rend.nombre_cadete}\n💰 ${pagoTxt}${rend.cliente_nombre ? `\n📍 Cliente: ${rend.cliente_nombre}` : ""}${mins ? `\n⏱ Tiempo: ${mins} min` : ""}`;
    const waUrl = `https://wa.me/${WA_NUM}?text=${encodeURIComponent(msg)}`;
    if (navigator.onLine) window.open(waUrl, "_blank");
    else alert("📵 Sin internet: la entrega quedó guardada y se le avisa sola al local cuando vuelva la señal.");

    setCargando(false);
    onActualizar();
    onVolver();
  };

  const guardarCorreccionPago = async () => {
    if (!nuevoPago) return alert("Seleccioná el medio de pago");
    if (nuevoPago === "Mixto") {
      if (!(parseFloat(nuevoMixEf)>0) || !(parseFloat(nuevoMixTr)>0)) return alert("Ingresá los montos");
    }
    setCargando(true);
    const ef = nuevoPago==="Mixto" ? parseFloat(nuevoMixEf)||0 : nuevoPago==="Efectivo" ? rend.monto : 0;
    const tr = nuevoPago==="Mixto" ? parseFloat(nuevoMixTr)||0 : nuevoPago==="Transferencia" ? rend.monto : 0;
    enviar("rendiciones_cadete", "update", rend.id, {
      medio_pago: nuevoPago,
      monto_efectivo: ef || null,
      monto_transferencia: tr || null,
    });
    setCargando(false);
    setCorrigiendoPago(false);
    onActualizar();
    onVolver();
  };

  if (rend.estado === "entregado") return (
    <div style={S.page}>
      <div style={S.header}>
        <button style={{ background:"none", border:"none", color:C.muted, fontSize:14, cursor:"pointer" }} onClick={onVolver}>← Volver</button>
        <div style={{ fontWeight:800, color:C.accent }}>Comanda #{rend.comanda}</div>
        <div style={{ width:60 }} />
      </div>
      <div style={{ padding:16 }}>
        <div style={{ ...S.card, textAlign:"center" }}>
          <div style={{ fontSize:36, marginBottom:8 }}>✅</div>
          <div style={{ fontWeight:800, fontSize:16, color:C.success, marginBottom:4 }}>Entregada</div>
          <div style={{ fontSize:13, color:C.muted }}>{rend.medio_pago} · {fmt(rend.monto)}</div>
          {tiempoEntrega && <div style={{ fontSize:12, color:C.muted, marginTop:4 }}>⏱ {tiempoEntrega} minutos</div>}
        </div>
        {rend.foto_salida && <img src={rend.foto_salida} alt="foto" style={{ width:"100%", borderRadius:10, marginBottom:12 }} />}

        {/* Corrección de forma de pago */}
        {!corrigiendoPago
          ? <button style={{ ...S.btn("warn"), marginTop:8 }} onClick={()=>{ setCorrigiendoPago(true); setNuevoPago(rend.medio_pago); }}>✏️ Corregir forma de pago</button>
          : <div style={{ ...S.card, border:`1px solid #ca8a04` }}>
              <div style={{ fontWeight:800, color:"#eab308", marginBottom:12 }}>Cambiar forma de pago</div>
              {["Efectivo","Transferencia","Mixto"].map(op=>(
                <button key={op} style={{ ...S.btn(nuevoPago===op?"warn":"neutral"), marginBottom:8, opacity:1,
                  border: nuevoPago===op ? `2px solid #eab308` : `1px solid ${C.border}` }}
                  onClick={()=>setNuevoPago(op)}>
                  {op==="Efectivo"?"💵":op==="Transferencia"?"📱":"🔀"} {op}
                </button>
              ))}
              {nuevoPago==="Mixto"&&<div style={{ marginTop:4 }}>
                <div style={S.label}>Efectivo $</div>
                <input style={S.input} type="number" placeholder="0" value={nuevoMixEf}
                  onChange={e=>{ setNuevoMixEf(e.target.value); setNuevoMixTr(String((rend.monto||0)-parseFloat(e.target.value||0))); }}/>
                <div style={S.label}>Transferencia $</div>
                <input style={S.input} type="number" placeholder="0" value={nuevoMixTr}
                  onChange={e=>{ setNuevoMixTr(e.target.value); setNuevoMixEf(String((rend.monto||0)-parseFloat(e.target.value||0))); }}/>
              </div>}
              <div style={{ display:"flex", gap:8, marginTop:4 }}>
                <button style={{ ...S.btn("neutral"), flex:1 }} onClick={()=>setCorrigiendoPago(false)}>Cancelar</button>
                <button style={{ ...S.btn("success"), flex:2 }} onClick={guardarCorreccionPago} disabled={cargando}>
                  {cargando?"Guardando...":"✅ Guardar corrección"}
                </button>
              </div>
            </div>
        }
      </div>
    </div>
  );

  return (
    <div style={S.page}>
      <div style={S.header}>
        <button style={{ background:"none", border:"none", color:C.muted, fontSize:14, cursor:"pointer" }} onClick={onVolver}>← Volver</button>
        <div style={{ fontWeight:800, color:C.accent }}>Confirmar entrega</div>
        <div style={{ width:60 }} />
      </div>
      <div style={{ padding:16 }}>
        <div style={S.card}>
          <div style={{ fontSize:12, color:C.muted, marginBottom:4 }}>Comanda</div>
          <div style={{ fontSize:22, fontWeight:800, color:C.text, marginBottom:8 }}>#{rend.comanda}</div>
          {rend.cliente_nombre && <div style={{ fontSize:13, color:C.muted }}>👤 {rend.cliente_nombre}</div>}
          {rend.cliente_direccion && <div style={{ fontSize:13, color:C.muted }}>📍 {rend.cliente_direccion}</div>}
          <div style={{ fontSize:18, fontWeight:800, color:C.accent, marginTop:8 }}>{fmt(rend.monto)}</div>
          <div style={{ fontSize:11, color:C.muted, marginTop:4 }}>Salida: {fmtHora(rend.hora_salida)}</div>
        </div>

        {rend.foto_salida && <img src={rend.foto_salida} alt="foto comanda" style={{ width:"100%", borderRadius:10, marginBottom:12 }} />}

        {/* Foto entrega opcional */}
        <input ref={fileRef} type="file" accept="image/*" capture="environment" style={{ display:"none" }} onChange={e=>{
          const file=e.target.files[0]; if(!file) return;
          comprimirFoto(file).then(d=>setFotoEntrega(d));
        }} />
        {fotoEntrega
          ? <div style={{ marginBottom:12, position:"relative" }}>
              <img src={fotoEntrega} alt="entrega" style={{ width:"100%", borderRadius:10, maxHeight:160, objectFit:"cover" }} />
              <button style={{ position:"absolute", top:8, right:8, background:C.danger, border:"none", color:"#fff", borderRadius:8, padding:"4px 10px", fontSize:12, cursor:"pointer" }}
                onClick={()=>setFotoEntrega(null)}>✕</button>
            </div>
          : <button style={{ ...S.btn("ghost"), background:C.card, border:`1px dashed ${C.border}`, color:C.muted, marginBottom:14 }}
              onClick={()=>fileRef.current.click()}>
              📷 Foto comprobante (opcional)
            </button>
        }

        <div style={{ fontSize:13, fontWeight:700, color:C.text, marginBottom:10 }}>¿Cómo pagó el cliente?</div>
        <button style={{ ...S.btn("success",true), marginBottom:10, opacity: medioPago==="Efectivo"?1:0.7 }} onClick={()=>setMedioPago("Efectivo")} disabled={cargando}>
          💵 Efectivo
        </button>
        <button style={{ ...S.btn("info",true), background:"#1d4ed8", marginBottom:10, opacity: medioPago==="Transferencia"?1:0.7 }} onClick={()=>setMedioPago("Transferencia")} disabled={cargando}>
          📱 Transferencia
        </button>
        <button style={{ ...S.btn("warn",true), marginBottom:14, opacity: medioPago==="Mixto"?1:0.7 }} onClick={()=>setMedioPago("Mixto")} disabled={cargando}>
          🔀 Mixto (efectivo + transferencia)
        </button>
        {medioPago==="Mixto" && (
          <div style={{ background: C.card, borderRadius:10, padding:"12px 14px", marginBottom:14, border:`1px solid ${C.border}` }}>
            <div style={{ fontSize:12, color:C.muted, marginBottom:4 }}>Total: {fmt(rend.monto)}</div>
            <div style={{ display:"flex", gap:10, marginBottom:8 }}>
              <div style={{ flex:1 }}>
                <div style={{ fontSize:11, color:C.muted, marginBottom:4 }}>💵 Efectivo</div>
                <input style={{ ...S.input, marginBottom:0 }} type="number" placeholder="0" value={mixtoEfectivo}
                  onChange={e=>{ setMixtoEfectivo(e.target.value); setMixtoTransfer(String((rend.monto||0)-parseFloat(e.target.value||0))); }} />
              </div>
              <div style={{ flex:1 }}>
                <div style={{ fontSize:11, color:C.muted, marginBottom:4 }}>📱 Transferencia</div>
                <input style={{ ...S.input, marginBottom:0 }} type="number" placeholder="0" value={mixtoTransfer}
                  onChange={e=>{ setMixtoTransfer(e.target.value); setMixtoEfectivo(String((rend.monto||0)-parseFloat(e.target.value||0))); }} />
              </div>
            </div>
          </div>
        )}
        {medioPago && (
          <button style={{ ...S.btn("success",true), background:"#15803d" }} onClick={()=>confirmarEntrega(medioPago)} disabled={cargando}>
            {cargando ? "Confirmando..." : "✅ Confirmar entrega"}
          </button>
        )}
      </div>
    </div>
  );
}

// ══════════════════════════════════════════
// APP ROOT
// ══════════════════════════════════════════
function EstadoRed() {
  const [n, setN] = useState(getOutbox().length);
  const [on, setOn] = useState(navigator.onLine);
  useEffect(() => {
    const u = () => { setN(getOutbox().length); setOn(navigator.onLine); };
    window.addEventListener("outbox", u); window.addEventListener("online", u); window.addEventListener("offline", u);
    const iv = setInterval(u, 4000);
    return () => { window.removeEventListener("outbox", u); window.removeEventListener("online", u); window.removeEventListener("offline", u); clearInterval(iv); };
  }, []);
  if (on && !n) return null;
  return <div style={{ fontSize:11, color: on ? C.warn : C.danger, textAlign:"right" }}>
    {on ? `↑ Enviando ${n}...` : `📵 Sin internet${n ? ` · ${n} sin enviar` : ""}`}
  </div>;
}

export default function App() {
  const [cadete, setCadete] = useState(() => getSession());
  const guardado = getTurnoLocal();
  const [turno, setTurno] = useState(() => (guardado && guardado.estado === "habilitado" && getSession()?.id === guardado.empleado_id) ? guardado : null);
  const [fichadaPend] = useState(() => (guardado && guardado.estado === "esperando" && getSession()?.id === guardado.empleado_id) ? guardado : null);

  // Envío automático de todo lo pendiente
  useEffect(() => {
    try { // pasa lo guardado por la versión anterior a la bandeja nueva
      const viejos = getPendientes();
      if (viejos.length) { setOutbox([...getOutbox(), ...viejos.map(d => ({ qid: gid(), tabla:"rendiciones_cadete", op:"insert", id:d.id, datos:d }))]); setPendientes([]); }
    } catch {}
    flush();
    const iv = setInterval(flush, 15000);
    window.addEventListener("online", flush);
    return () => { clearInterval(iv); window.removeEventListener("online", flush); };
  }, []);

  // Si el local cerró o bloqueó el turno, se sale solo
  useEffect(() => {
    if (!turno) return;
    const chk = async () => {
      if (!navigator.onLine) return;
      try {
        const { data } = await supabase.from("turnos_cadete").select("estado,hora_cierre").eq("id", turno.id).maybeSingle();
        if (data && (data.hora_cierre || data.estado === "bloqueado" || data.estado === "cerrado")) { clearTurnoLocal(); setTurno(null); }
      } catch {}
    };
    const iv = setInterval(chk, 30000);
    return () => clearInterval(iv);
  }, [turno?.id]); // eslint-disable-line

  const handleLogin = session => { setCadete(session); setTurno(null); };
  const handleFichado = turnoData => { setTurnoLocal(turnoData); setTurno(turnoData); };
  const handleCerrar = () => { clearTurnoLocal(); clearSession(); setCadete(null); setTurno(null); };

  if (!cadete) return <LoginScreen onLogin={handleLogin} />;
  if (!turno) return <FichadaScreen cadete={cadete} onFichado={handleFichado} inicial={fichadaPend} />;
  return <MainScreen cadete={cadete} turno={turno} onCerrar={handleCerrar} />;
}
