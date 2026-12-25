/**
 * API del Gestor de Garantías — Ferre Don Nico
 * ---------------------------------------------
 * Conecta la app directamente con esta hoja de Google Sheets y manda los avisos
 * automáticos por WhatsApp (API oficial de Meta).
 *
 * Instalación (una sola vez):
 *   1. En la hoja de garantías: Extensiones > Apps Script. Borra lo que haya y pega este archivo.
 *   2. Configuración del proyecto (engrane): Zona horaria = (GMT-06:00) Ciudad de México.
 *   3. Configuración del proyecto > Propiedades del script. Agrega:
 *        API_KEY                 la clave que comparte con la app (VITE_SHEETS_API_KEY)
 *        WHATSAPP_TOKEN          la clave de WhatsApp de Meta (nunca en el código)
 *        AVISO_GERENCIA          Nombre:521XXXXXXXXXX,Nombre:521XXXXXXXXXX
 *        WHATSAPP_MODO_PRUEBA    true  (todo llega solo al número de prueba)
 *        WHATSAPP_NUMERO_PRUEBA  521XXXXXXXXXX (tu número)
 *   4. Ejecuta probarConexion y luego probarWhatsApp (autoriza los permisos que pida).
 *   5. Ejecuta instalarActivador UNA vez: programa la revisión diaria de las 10:00.
 *   6. Implementar > Administrar implementaciones > Editar (lápiz) > Versión: Nueva versión.
 *      Así la URL /exec sigue siendo la misma y la app no cambia nada.
 *
 * Primera instalación (sin implementación previa): Implementar > Nueva implementación >
 * Aplicación web, Ejecutar como: Yo, Acceso: Cualquier usuario. La URL /exec va en
 * VITE_SHEETS_API_URL de la app.
 */

var CONFIG = {
  // Clave compartida con la app. Mejor ponla en Propiedades del script (API_KEY).
  API_KEY: 'CAMBIA-ESTA-CLAVE',
  // Nombre de la pestaña de garantías. Vacío = usa la primera pestaña.
  SHEET_GARANTIAS: '',
  FOLIO_PREFIJO: 'GAR-',
  FOLIO_DIGITOS: 4,
  ZONA: 'America/Mexico_City',

  // WhatsApp Cloud API (Meta). La clave NO va aquí: va en Propiedades (WHATSAPP_TOKEN).
  WA_URL: 'https://graph.facebook.com/v25.0/1514564795079297/messages',
  WA_IDIOMA: 'es_MX',
  // Hoja donde el receptor de Meta escribe los estados (entregado / leído / falló).
  WA_HOJA_RESPUESTAS: '1OY8Ml7iwUEGlebF1VFRq0B2Isa3VjpSyuKrQCZwqmZ8',
  // Mensajes automáticos solo de 9:00 a 19:00 (hora de México).
  HORA_INICIO: 9,
  HORA_FIN: 19,
  // Mismo calendario que la app (src/lib/estatus.ts).
  MAX_AVISOS: 3,
  DIA_AVISO_2: 6,   // días después del 1er aviso
  DIA_AVISO_3: 15,  // días después del 1er aviso (9 después del 2º)
  DIAS_ALERTA_GERENCIA: 30
};

var PLANTILLA = {
  RECIBIDA: 'garantia_recibida',
  EN_TIENDA: 'garantia_en_tienda',
  CAMBIO: 'garantia_cambio_autorizado',
  RECORDATORIO: 'garantia_recordatorio',
  SIN_RECOGER: 'garantia_sin_recoger'
};

// Columnas de la hoja (se agregan solas si faltan; las que ya existen no se tocan).
var HEADERS = [
  'folio', 'cliente', 'direccion', 'telefono', 'fechaRecibo', 'proveedor',
  'motivo', 'codigo', 'descripcion', 'cantidad', 'observaciones', 'estatus',
  'fechaEmbarque', 'fechaEntrega', 'avisos', 'ultimoAviso', 'actualizado',
  'aceptaWhatsapp', 'fechaLista', 'avisosWhatsapp', 'waUltimoId',
  'waUltimoEstado', 'waError', 'alertaGerencia'
];

// Campos que la app puede modificar después del registro.
var CAMPOS_EDITABLES = ['estatus', 'fechaEmbarque', 'fechaEntrega', 'observaciones'];
var ESTATUS_VALIDOS = ['Sin Enviar', 'En proceso', 'En Tienda', 'Nota de Crédito', 'Listo'];
var ESTATUS_LISTA = ['En Tienda', 'Nota de Crédito']; // ya puede pasar por ella

function doGet(e) {
  return handle_((e && e.parameter) || {});
}

function doPost(e) {
  var body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: 'Solicitud inválida' });
  }
  return handle_(body);
}

function handle_(params) {
  try {
    if (!params.key || params.key !== getApiKey_()) {
      return json_({ ok: false, error: 'Clave de acceso inválida' });
    }
    switch (params.action) {
      case 'ping':
        return json_({ ok: true, data: 'ok' });
      case 'list':
        return json_({ ok: true, data: leerGarantias_() });
      case 'get':
        return json_({ ok: true, data: buscarPorFolio_(params.folio) });
      case 'nextFolio':
        return json_({ ok: true, data: siguienteFolio_(leerGarantias_()) });
      case 'create':
        return json_({ ok: true, data: crearYAvisar_(params.data) });
      case 'update':
        return json_({ ok: true, data: actualizarYAvisar_(params.folio, params.data) });
      case 'registrarAviso':
        return json_({ ok: true, data: withLock_(function () { return registrarAviso_(params.folio); }) });
      case 'enviarAviso':
        return json_({ ok: true, data: enviarAvisoManual_(params.folio) });
      default:
        return json_({ ok: false, error: 'Acción no válida: ' + params.action });
    }
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

/** Permite guardar la clave en Propiedades del script en lugar de en el código. */
function getApiKey_() {
  var fromProps = PropertiesService.getScriptProperties().getProperty('API_KEY');
  return fromProps || CONFIG.API_KEY;
}

function prop_(nombre) {
  return String(PropertiesService.getScriptProperties().getProperty(nombre) || '').trim();
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/** Evita que dos cajas guarden al mismo tiempo y se repita un folio. */
function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function getSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = CONFIG.SHEET_GARANTIAS
    ? ss.getSheetByName(CONFIG.SHEET_GARANTIAS)
    : ss.getSheets()[0];
  if (!sheet) throw new Error('No existe la pestaña "' + CONFIG.SHEET_GARANTIAS + '"');
  return sheet;
}

/** Asegura que la hoja tenga todas las columnas y regresa los encabezados. */
function asegurarEncabezados_(sheet) {
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var headers = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0]
    .map(function (h) { return String(h).trim(); });
  if (headers.length === 1 && headers[0] === '') headers = [];
  HEADERS.forEach(function (h) {
    if (headers.indexOf(h) === -1) {
      headers.push(h);
      sheet.getRange(1, headers.length).setValue(h);
    }
  });
  return headers;
}

function leerGarantias_() {
  var sheet = getSheet_();
  var values = sheet.getDataRange().getDisplayValues();
  if (values.length < 2) return [];
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var rows = [];
  for (var r = 1; r < values.length; r++) {
    var row = values[r];
    var vacia = row.every(function (v) { return String(v).trim() === ''; });
    if (vacia) continue;
    var obj = {};
    for (var c = 0; c < headers.length; c++) {
      if (headers[c]) obj[headers[c]] = row[c];
    }
    rows.push(obj);
  }
  return rows;
}

/** Acepta "GAR-0015", "gar-15", "15" y los convierte al formato GAR-0015. */
function normalizarFolio_(folio) {
  var f = String(folio || '').trim().toUpperCase();
  if (!f) return '';
  var soloNumero = f.replace(CONFIG.FOLIO_PREFIJO, '').replace(/\D/g, '');
  if (/^\d+$/.test(f) || /^GAR-?\d+$/.test(f)) {
    return CONFIG.FOLIO_PREFIJO + padNum_(parseInt(soloNumero, 10));
  }
  return f;
}

function padNum_(n) {
  var s = String(n);
  while (s.length < CONFIG.FOLIO_DIGITOS) s = '0' + s;
  return s;
}

function numeroFolio_(folio) {
  var n = parseInt(String(folio || '').replace(/\D/g, ''), 10);
  return isNaN(n) ? 0 : n;
}

function siguienteFolio_(garantias) {
  var max = 0;
  garantias.forEach(function (g) {
    var n = numeroFolio_(g.folio);
    if (n > max) max = n;
  });
  return CONFIG.FOLIO_PREFIJO + padNum_(max + 1);
}

function buscarPorFolio_(folio) {
  var buscado = normalizarFolio_(folio);
  if (!buscado) throw new Error('Falta el folio');
  var garantias = leerGarantias_();
  for (var i = 0; i < garantias.length; i++) {
    if (normalizarFolio_(garantias[i].folio) === buscado) return garantias[i];
  }
  return null;
}

function filaDeFolio_(sheet, headers, folio) {
  var col = headers.indexOf('folio') + 1;
  var lastRow = sheet.getLastRow();
  if (col < 1 || lastRow < 2) return -1;
  var buscado = normalizarFolio_(folio);
  var folios = sheet.getRange(2, col, lastRow - 1, 1).getDisplayValues();
  for (var i = 0; i < folios.length; i++) {
    if (normalizarFolio_(folios[i][0]) === buscado) return i + 2;
  }
  return -1;
}

function leerFila_(sheet, headers, rowIndex) {
  var valores = sheet.getRange(rowIndex, 1, 1, headers.length).getDisplayValues()[0];
  var obj = {};
  headers.forEach(function (h, i) { if (h) obj[h] = valores[i]; });
  return obj;
}

/** Escribe varios campos de una fila como texto plano. */
function escribirCampos_(sheet, headers, rowIndex, campos) {
  Object.keys(campos).forEach(function (campo) {
    var col = headers.indexOf(campo) + 1;
    if (col < 1) return;
    var cell = sheet.getRange(rowIndex, col);
    cell.setNumberFormat('@');
    cell.setValue(toCell_(campos[campo]));
  });
}

function toCell_(value) {
  if (value === null || value === undefined) return '';
  return String(value);
}

// =====================================================================
// Registro, cambio de estatus y avisos
// =====================================================================

/** Registra una garantía nueva. El folio lo asigna el servidor (nunca se repite). */
function crear_(g) {
  if (!g) throw new Error('Faltan los datos de la garantía');
  if (!String(g.cliente || '').trim()) throw new Error('Falta el nombre del cliente');

  var sheet = getSheet_();
  var headers = asegurarEncabezados_(sheet);
  var ahora = new Date().toISOString();

  var nueva = {};
  HEADERS.forEach(function (h) { nueva[h] = g[h] !== undefined ? g[h] : ''; });
  nueva.folio = siguienteFolio_(leerGarantias_());
  nueva.fechaRecibo = g.fechaRecibo || ahora;
  nueva.estatus = 'Sin Enviar';
  nueva.fechaEmbarque = '';
  nueva.fechaEntrega = '';
  nueva.actualizado = ahora;
  nueva.avisos = 0;
  nueva.ultimoAviso = '';
  nueva.cantidad = Math.max(1, parseInt(g.cantidad, 10) || 1);
  // Consentimiento: solo "si" o "no". El resto de las columnas de WhatsApp las llena el script.
  nueva.aceptaWhatsapp = esSi_(g.aceptaWhatsapp) ? 'si' : 'no';
  ['fechaLista', 'avisosWhatsapp', 'waUltimoId', 'waUltimoEstado', 'waError', 'alertaGerencia']
    .forEach(function (h) { nueva[h] = ''; });

  var fila = headers.map(function (h) { return toCell_(nueva[h]); });
  var rowIndex = sheet.getLastRow() + 1;
  var range = sheet.getRange(rowIndex, 1, 1, headers.length);
  range.setNumberFormat('@'); // texto plano: evita que Sheets cambie fechas, folios o teléfonos
  range.setValues([fila]);
  return nueva;
}

/** Guarda la garantía y, si el cliente aceptó, le manda el comprobante (a cualquier hora). */
function crearYAvisar_(datos) {
  var g = withLock_(function () { return crear_(datos); });
  var wa;
  try {
    if (!aceptaAvisos_(g)) {
      wa = { enviado: false, motivo: 'sin-consentimiento' };
    } else {
      var res = enviarPlantilla_(telMeta_(g.telefono), PLANTILLA.RECIBIDA, [
        nombreCliente_(g), g.folio, producto_(g), g.motivo, fechaCorta_(g.fechaRecibo)
      ]);
      var fresca = withLock_(function () { return guardarResultadoWa_(g.folio, 'R', res, false); });
      if (fresca) g = fresca;
      wa = { enviado: res.ok, error: res.ok ? '' : res.error };
    }
  } catch (err) {
    // WhatsApp nunca frena el registro.
    wa = { enviado: false, error: String((err && err.message) || err) };
  }
  g._whatsapp = wa;
  return g;
}

/** Actualiza solo los campos permitidos (estatus, fechas, observaciones). */
function actualizar_(folio, cambios) {
  if (!folio) throw new Error('Falta el folio');
  if (!cambios) throw new Error('No hay cambios que guardar');
  if (cambios.estatus && ESTATUS_VALIDOS.indexOf(cambios.estatus) === -1) {
    throw new Error('Estatus no válido: ' + cambios.estatus);
  }

  var sheet = getSheet_();
  var headers = asegurarEncabezados_(sheet);
  var rowIndex = filaDeFolio_(sheet, headers, folio);
  if (rowIndex === -1) throw new Error('No se encontró el folio ' + folio);

  var antes = leerFila_(sheet, headers, rowIndex);
  var ahora = new Date().toISOString();
  var escribir = { actualizado: ahora };
  CAMPOS_EDITABLES.forEach(function (campo) {
    if (cambios[campo] !== undefined) escribir[campo] = cambios[campo];
  });

  var cambioALista = !!cambios.estatus && cambios.estatus !== antes.estatus &&
    ESTATUS_LISTA.indexOf(cambios.estatus) !== -1;
  // Fecha en que el cliente ya puede pasar por ella (solo la primera vez).
  if (cambioALista && !String(antes.fechaLista || '').trim()) escribir.fechaLista = ahora;

  escribirCampos_(sheet, headers, rowIndex, escribir);
  return {
    garantia: leerFila_(sheet, headers, rowIndex),
    // 1er aviso solo si el estatus cambió y todavía no se le ha avisado.
    primerAviso: cambioALista && (parseInt(antes.avisos, 10) || 0) === 0
  };
}

/** Cambia el estatus y, si toca, manda el 1er aviso por WhatsApp. */
function actualizarYAvisar_(folio, cambios) {
  var r = withLock_(function () { return actualizar_(folio, cambios); });
  var g = r.garantia;
  var wa = null;
  if (r.primerAviso) {
    try {
      if (!aceptaAvisos_(g)) {
        wa = { enviado: false, motivo: 'sin-consentimiento' };
      } else if (!dentroDeHorario_()) {
        // Fuera de horario: lo manda la revisión diaria del día siguiente.
        wa = { enviado: false, pendiente: true };
      } else {
        var res = enviarAvisoCliente_(g, 1);
        var fresca = withLock_(function () { return guardarResultadoWa_(g.folio, '1', res, true); });
        if (fresca) g = fresca;
        wa = { enviado: res.ok, aviso: 1, error: res.ok ? '' : res.error };
      }
    } catch (err) {
      wa = { enviado: false, error: String((err && err.message) || err) };
    }
  }
  if (wa) g._whatsapp = wa;
  return g;
}

/** Botón "Avisar por WhatsApp" de la app: manda el aviso que sigue por la API. */
function enviarAvisoManual_(folio) {
  var g = buscarPorFolio_(folio);
  if (!g) throw new Error('No se encontró el folio ' + folio);
  if (ESTATUS_LISTA.indexOf(g.estatus) === -1) {
    throw new Error('Solo se avisa cuando la garantía está En tienda o con Nota de crédito');
  }
  var avisos = parseInt(g.avisos, 10) || 0;
  if (avisos >= CONFIG.MAX_AVISOS) throw new Error('Ya se dieron ' + CONFIG.MAX_AVISOS + ' avisos: lo decide el gerente');
  if (!aceptaAvisos_(g)) {
    g._whatsapp = { enviado: false, motivo: 'sin-consentimiento' };
    return g;
  }
  var numero = avisos + 1;
  var res;
  try {
    res = enviarAvisoCliente_(g, numero);
  } catch (err) {
    res = { ok: false, error: String((err && err.message) || err) };
  }
  var fresca = withLock_(function () { return guardarResultadoWa_(g.folio, String(numero), res, true); });
  if (fresca) g = fresca;
  g._whatsapp = { enviado: res.ok, aviso: numero, error: res.ok ? '' : res.error };
  return g;
}

/** Suma 1 al contador de avisos al cliente y guarda la fecha del aviso. */
function registrarAviso_(folio) {
  if (!folio) throw new Error('Falta el folio');
  var sheet = getSheet_();
  var headers = asegurarEncabezados_(sheet);
  var rowIndex = filaDeFolio_(sheet, headers, folio);
  if (rowIndex === -1) throw new Error('No se encontró el folio ' + folio);
  sumarAviso_(sheet, headers, rowIndex);
  return leerFila_(sheet, headers, rowIndex);
}

function sumarAviso_(sheet, headers, rowIndex) {
  var actual = parseInt(leerFila_(sheet, headers, rowIndex).avisos, 10) || 0;
  var ahora = new Date().toISOString();
  escribirCampos_(sheet, headers, rowIndex, { avisos: actual + 1, ultimoAviso: ahora, actualizado: ahora });
}

/**
 * Anota el resultado de un envío en la fila. tipo: R (comprobante), 1, 2, 3 (avisos).
 * Si Meta lo aceptó y sumar es true, suma el aviso (misma lógica que registrarAviso_).
 * Llamar dentro de withLock_.
 */
function guardarResultadoWa_(folio, tipo, res, sumar) {
  var sheet = getSheet_();
  var headers = asegurarEncabezados_(sheet);
  var rowIndex = filaDeFolio_(sheet, headers, folio);
  if (rowIndex === -1) return null;
  var fila = leerFila_(sheet, headers, rowIndex);
  var campos = {
    avisosWhatsapp: agregarHistorial_(fila.avisosWhatsapp, tipo, res.ok ? res.id : 'ERR'),
    waUltimoId: res.ok ? res.id : '',
    waUltimoEstado: res.ok ? 'enviado' : 'falló',
    waError: res.ok ? '' : etiquetaTipo_(tipo) + ': ' + res.error
  };
  escribirCampos_(sheet, headers, rowIndex, campos);
  if (res.ok && sumar) sumarAviso_(sheet, headers, rowIndex);
  return leerFila_(sheet, headers, rowIndex);
}

// =====================================================================
// Revisión diaria (activador de las 10:00)
// =====================================================================

/** Programa revisarAvisosDiarios todos los días a las 10:00 (hora de México). Ejecutar una vez. */
function instalarActivador() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'revisarAvisosDiarios') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('revisarAvisosDiarios')
    .timeBased()
    .everyDays(1)
    .atHour(10)
    .inTimezone(CONFIG.ZONA)
    .create();
  Logger.log('Listo: revisarAvisosDiarios correrá todos los días entre 10:00 y 11:00 (hora de México).');
}

/**
 * Revisa todas las garantías listas para recoger:
 *  - actualiza los estados de entrega (entregado / leído / falló),
 *  - manda el 1er aviso que quedó pendiente por horario,
 *  - manda el 2º aviso (6 días después del 1º) y el 3º (9 días después del 2º),
 *  - avisa a gerencia si ya hay 3 avisos y 30 días sin que el cliente pase.
 */
function revisarAvisosDiarios() {
  var resumen = { estados: 0, avisos: 0, alertas: 0, errores: [] };

  try {
    resumen.estados = actualizarEstadosEntrega_(resumen.errores);
  } catch (err) {
    resumen.errores.push('Estados de entrega: ' + ((err && err.message) || err));
  }

  var puedeMandar = dentroDeHorario_();
  if (!puedeMandar) {
    Logger.log('Fuera de horario (' + CONFIG.HORA_INICIO + ':00 a ' + CONFIG.HORA_FIN + ':00): no se mandan avisos.');
  }

  var hoy = fechaDia_(new Date().toISOString());
  var gerencia = destinatariosGerencia_();

  leerGarantias_().forEach(function (g) {
    if (ESTATUS_LISTA.indexOf(g.estatus) === -1) return;
    var avisos = parseInt(g.avisos, 10) || 0;
    var historial = String(g.avisosWhatsapp || '');

    // Avisos al cliente: máximo 1 mensaje por garantía al día y nunca más de 3.
    if (puedeMandar && aceptaAvisos_(g) && avisos < CONFIG.MAX_AVISOS &&
        fechaDia_(g.ultimoAviso) !== hoy) {
      var numero = 0;
      if (avisos === 0) {
        numero = 1;
      } else if (avisos === 1 && diasEntre_(g.ultimoAviso) >= CONFIG.DIA_AVISO_2) {
        numero = 2;
      } else if (avisos === 2 && diasEntre_(g.ultimoAviso) >= CONFIG.DIA_AVISO_3 - CONFIG.DIA_AVISO_2) {
        numero = 3;
      }
      // Si ese aviso ya se intentó y falló, no se repite solo: sale en el Reporte para avisar por llamada.
      if (numero && !yaIntentado_(historial, String(numero))) {
        var res;
        try {
          res = enviarAvisoCliente_(g, numero);
        } catch (err) {
          res = { ok: false, error: String((err && err.message) || err) };
        }
        withLock_(function () { guardarResultadoWa_(g.folio, String(numero), res, true); });
        if (res.ok) resumen.avisos++;
        else resumen.errores.push(g.folio + ' aviso ' + numero + ': ' + res.error);
        avisos += res.ok ? 1 : 0;
      }
    }

    // Aviso interno a gerencia (una sola vez).
    var desde = g.fechaLista || g.ultimoAviso;
    if (puedeMandar && avisos >= CONFIG.MAX_AVISOS && !String(g.alertaGerencia || '').trim() &&
        desde && diasEntre_(desde) >= CONFIG.DIAS_ALERTA_GERENCIA) {
      if (!gerencia.length) {
        resumen.errores.push(g.folio + ': falta AVISO_GERENCIA en Propiedades del script');
        return;
      }
      var alguno = false;
      gerencia.forEach(function (d) {
        var r;
        try {
          r = enviarPlantilla_(d.tel, PLANTILLA.SIN_RECOGER,
            [d.nombre, g.folio, nombreCompletoCliente_(g), producto_(g), String(diasEntre_(desde))]);
        } catch (err) {
          r = { ok: false, error: String((err && err.message) || err) };
        }
        if (r.ok) alguno = true;
        else resumen.errores.push(g.folio + ' aviso a ' + d.nombre + ': ' + r.error);
      });
      if (alguno) {
        withLock_(function () { escribirEnFolio_(g.folio, { alertaGerencia: new Date().toISOString() }); });
        resumen.alertas++;
      }
    }
  });

  Logger.log('Estados actualizados: ' + resumen.estados + ' · Avisos enviados: ' + resumen.avisos +
    ' · Avisos a gerencia: ' + resumen.alertas);
  if (resumen.errores.length) {
    console.error('Errores (' + resumen.errores.length + '):\n' + resumen.errores.join('\n'));
  }
  return resumen;
}

/**
 * Lee la hoja "Respuestas WhatsApp" y actualiza el estado de los mensajes enviados.
 * Si un aviso no se entregó: lo resta del contador y lo anota en observaciones.
 */
function actualizarEstadosEntrega_(errores) {
  var hoja = SpreadsheetApp.openById(CONFIG.WA_HOJA_RESPUESTAS).getSheets()[0];
  var valores = hoja.getDataRange().getDisplayValues();
  if (valores.length < 2) return 0;
  var enc = valores[0].map(function (h) { return quitarAcentos_(String(h).trim().toLowerCase()); });
  var colId = enc.indexOf('id mensaje');
  var colEstado = enc.indexOf('estado');
  if (colId === -1 || colEstado === -1) {
    errores.push('La hoja de respuestas no tiene las columnas "ID mensaje" y "Estado"');
    return 0;
  }
  // Mejor estado conocido por id (falló > leído > entregado > enviado).
  var estados = {};
  for (var r = 1; r < valores.length; r++) {
    var id = String(valores[r][colId]).trim();
    var est = normalizarEstado_(valores[r][colEstado]);
    if (!id || !est) continue;
    if (!estados[id] || rangoEstado_(est) > rangoEstado_(estados[id])) estados[id] = est;
  }

  var cambios = 0;
  leerGarantias_().forEach(function (g) {
    var historial = String(g.avisosWhatsapp || '');
    var ultimo = String(g.waUltimoId || '').trim();
    var nuevoEstado = ultimo && estados[ultimo];
    var fallidos = parseHistorial_(historial).filter(function (e) {
      return e.id !== 'ERR' && !e.procesado && estados[e.id] === 'falló';
    });
    var cambiaEstado = nuevoEstado && nuevoEstado !== g.waUltimoEstado;
    if (!cambiaEstado && !fallidos.length) return;

    withLock_(function () {
      var sheet = getSheet_();
      var headers = asegurarEncabezados_(sheet);
      var rowIndex = filaDeFolio_(sheet, headers, g.folio);
      if (rowIndex === -1) return;
      var fila = leerFila_(sheet, headers, rowIndex);
      var campos = {};
      if (cambiaEstado) campos.waUltimoEstado = nuevoEstado;
      if (fallidos.length) {
        var avisos = parseInt(fila.avisos, 10) || 0;
        var notas = [];
        var hist = String(fila.avisosWhatsapp || '');
        fallidos.forEach(function (e) {
          hist = marcarProcesado_(hist, e.tipo, e.id);
          if (e.tipo === 'R') {
            notas.push('Comprobante por WhatsApp no entregado');
          } else {
            avisos = Math.max(0, avisos - 1);
            notas.push('Aviso ' + e.tipo + ' por WhatsApp no entregado, avisar por llamada');
          }
        });
        var marca = '[' + fechaCorta_(new Date().toISOString()) + '] ';
        campos.avisos = avisos;
        campos.avisosWhatsapp = hist;
        campos.waError = notas.join(' · ');
        campos.observaciones = [String(fila.observaciones || '').trim(), marca + notas.join('. ') + '.']
          .filter(Boolean).join(' ');
        campos.actualizado = new Date().toISOString();
      }
      escribirCampos_(sheet, headers, rowIndex, campos);
      cambios++;
    });
  });
  return cambios;
}

function escribirEnFolio_(folio, campos) {
  var sheet = getSheet_();
  var headers = asegurarEncabezados_(sheet);
  var rowIndex = filaDeFolio_(sheet, headers, folio);
  if (rowIndex !== -1) escribirCampos_(sheet, headers, rowIndex, campos);
}

// =====================================================================
// WhatsApp Cloud API
// =====================================================================

/** Elige la plantilla del aviso n (1 = ya puede pasar, 2 y 3 = recordatorios). */
function enviarAvisoCliente_(g, numero) {
  if (numero === 1) {
    var plantilla = g.estatus === 'Nota de Crédito' ? PLANTILLA.CAMBIO : PLANTILLA.EN_TIENDA;
    return enviarPlantilla_(telMeta_(g.telefono), plantilla, [nombreCliente_(g), g.folio, producto_(g)]);
  }
  var cierre = numero === 2
    ? 'Te esperamos en tienda.'
    : 'Es el último aviso: si no pasas por ella, el caso pasa a revisión de la gerencia.';
  return enviarPlantilla_(telMeta_(g.telefono), PLANTILLA.RECORDATORIO, [
    nombreCliente_(g), g.folio, producto_(g), fechaCorta_(g.fechaLista || g.ultimoAviso),
    String(numero), cierre
  ]);
}

/**
 * Manda una plantilla aprobada. Regresa { ok, id } o { ok: false, error }.
 * En modo prueba todo llega al número de prueba.
 */
function enviarPlantilla_(telefono, plantilla, parametros) {
  var token = prop_('WHATSAPP_TOKEN');
  if (!token) return { ok: false, error: 'Falta WHATSAPP_TOKEN en Propiedades del script' };
  var destino = telefono;
  if (modoPrueba_()) {
    destino = prop_('WHATSAPP_NUMERO_PRUEBA').replace(/\D/g, '');
    if (!destino) return { ok: false, error: 'Modo prueba: falta WHATSAPP_NUMERO_PRUEBA en Propiedades del script' };
  }
  if (!/^\d{12,13}$/.test(String(destino))) return { ok: false, error: 'Teléfono no válido' };

  var cuerpo = {
    messaging_product: 'whatsapp',
    to: destino,
    type: 'template',
    template: {
      name: plantilla,
      language: { code: CONFIG.WA_IDIOMA },
      components: [{
        type: 'body',
        parameters: parametros.map(function (p) { return { type: 'text', text: limpiarParam_(p) }; })
      }]
    }
  };
  var resp = UrlFetchApp.fetch(CONFIG.WA_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify(cuerpo),
    muteHttpExceptions: true
  });
  var datos = {};
  try { datos = JSON.parse(resp.getContentText()); } catch (e) { datos = {}; }
  var id = datos.messages && datos.messages[0] && datos.messages[0].id;
  if (resp.getResponseCode() >= 200 && resp.getResponseCode() < 300 && id) {
    return { ok: true, id: id };
  }
  var e = datos.error || {};
  var detalle = (e.error_data && e.error_data.details) || e.message || ('HTTP ' + resp.getResponseCode());
  var error = (e.code ? e.code + ' ' : '') + detalle;
  if (e.code === 132001) error += ' (la plantilla ' + plantilla + ' aún no está aprobada)';
  return { ok: false, error: String(error).slice(0, 300) };
}

/** Meta rechaza parámetros vacíos, con saltos de línea, tabuladores o muchos espacios seguidos. */
function limpiarParam_(valor) {
  var t = String(valor === null || valor === undefined ? '' : valor)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (t.length > 300) t = t.slice(0, 297) + '...';
  return t || '—';
}

function telMeta_(tel10) {
  return '521' + String(tel10 || '').replace(/\D/g, '');
}

function aceptaAvisos_(g) {
  return esSi_(g.aceptaWhatsapp) && String(g.telefono || '').replace(/\D/g, '').length === 10;
}

function esSi_(v) {
  return v === true || /^(si|sí|true|1)$/i.test(String(v || '').trim());
}

function modoPrueba_() {
  return esSi_(prop_('WHATSAPP_MODO_PRUEBA'));
}

/** AVISO_GERENCIA = "Nombre:521XXXXXXXXXX,Nombre:521XXXXXXXXXX" */
function destinatariosGerencia_() {
  return prop_('AVISO_GERENCIA').split(',').map(function (par) {
    var partes = par.split(':');
    return { nombre: String(partes[0] || '').trim(), tel: String(partes[1] || '').replace(/\D/g, '') };
  }).filter(function (d) { return d.nombre && d.tel; });
}

function dentroDeHorario_() {
  var hora = parseInt(Utilities.formatDate(new Date(), CONFIG.ZONA, 'H'), 10);
  return hora >= CONFIG.HORA_INICIO && hora < CONFIG.HORA_FIN;
}

function nombreCliente_(g) {
  var nombre = String(g.cliente || '').trim().split(/\s+/)[0] || '';
  return (modoPrueba_() ? '[PRUEBA] ' : '') + nombre;
}

function nombreCompletoCliente_(g) {
  return (modoPrueba_() ? '[PRUEBA] ' : '') + String(g.cliente || '').trim();
}

function producto_(g) {
  return [g.codigo, g.descripcion].map(function (v) { return String(v || '').trim(); })
    .filter(Boolean).join(' - ');
}

// ---------- Historial corto: "R:wamid;1:wamid;2:ERR;3:wamid:X" (X = falla ya procesada) ----------

function agregarHistorial_(historial, tipo, id) {
  return [String(historial || '').trim(), tipo + ':' + id].filter(Boolean).join(';');
}

function parseHistorial_(historial) {
  return String(historial || '').split(';').map(function (s) {
    var p = s.trim().split(':');
    return { tipo: p[0], id: p[1] || '', procesado: p[2] === 'X' };
  }).filter(function (e) { return e.tipo && e.id; });
}

function yaIntentado_(historial, tipo) {
  return parseHistorial_(historial).some(function (e) { return e.tipo === tipo; });
}

function marcarProcesado_(historial, tipo, id) {
  return String(historial || '').split(';').map(function (s) {
    return s.trim() === tipo + ':' + id ? s.trim() + ':X' : s;
  }).join(';');
}

function etiquetaTipo_(tipo) {
  return tipo === 'R' ? 'Comprobante' : 'Aviso ' + tipo;
}

// ---------- Estados de entrega ----------

function normalizarEstado_(valor) {
  var v = quitarAcentos_(String(valor || '').toLowerCase());
  if (/fail|fall|error|undeliver|no entreg/.test(v)) return 'falló';
  if (/read|leid|visto/.test(v)) return 'leído';
  if (/deliver|entreg/.test(v)) return 'entregado';
  if (/sent|envi/.test(v)) return 'enviado';
  return '';
}

function rangoEstado_(estado) {
  return { 'enviado': 1, 'entregado': 2, 'leído': 3, 'falló': 4 }[estado] || 0;
}

function quitarAcentos_(s) {
  return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// ---------- Fechas (hora de México) ----------

function fechaCorta_(iso) {
  var d = new Date(iso);
  if (!iso || isNaN(d.getTime())) return '—';
  return Utilities.formatDate(d, CONFIG.ZONA, 'dd/MM/yyyy');
}

function fechaDia_(iso) {
  var d = new Date(iso);
  if (!iso || isNaN(d.getTime())) return '';
  return Utilities.formatDate(d, CONFIG.ZONA, 'yyyy-MM-dd');
}

/** Días de calendario (hora de México) entre la fecha y hoy. */
function diasEntre_(iso) {
  var desde = fechaDia_(iso);
  if (!desde) return 0;
  var hoy = fechaDia_(new Date().toISOString());
  var a = desde.split('-'), b = hoy.split('-');
  return Math.round((Date.UTC(b[0], b[1] - 1, b[2]) - Date.UTC(a[0], a[1] - 1, a[2])) / 86400000);
}

// =====================================================================
// Pruebas desde el editor
// =====================================================================

/** Ejecuta esta función desde el editor para confirmar que todo está bien. */
function probarConexion() {
  var garantias = leerGarantias_();
  Logger.log('Pestaña: ' + getSheet_().getName());
  Logger.log('Garantías registradas: ' + garantias.length);
  Logger.log('Siguiente folio: ' + siguienteFolio_(garantias));
  Logger.log('Modo prueba de WhatsApp: ' + (modoPrueba_() ? 'encendido' : 'APAGADO'));
  Logger.log('Clave de WhatsApp: ' + (prop_('WHATSAPP_TOKEN') ? 'configurada' : 'FALTA'));
  Logger.log('Destinatarios de gerencia: ' + destinatariosGerencia_().map(function (d) { return d.nombre; }).join(', '));
}

/** Manda una plantilla de ejemplo al número de prueba (solo con el modo prueba encendido). */
function probarWhatsApp() {
  if (!modoPrueba_()) throw new Error('Enciende WHATSAPP_MODO_PRUEBA=true antes de probar.');
  var res = enviarPlantilla_('', PLANTILLA.EN_TIENDA, ['[PRUEBA] Cliente', 'GAR-0000', '12345 - Producto de prueba']);
  Logger.log(res.ok ? 'Enviado. Id: ' + res.id : 'No se pudo mandar: ' + res.error);
}
