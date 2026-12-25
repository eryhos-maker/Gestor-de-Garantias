export type EstatusGarantia =
  | 'Sin Enviar'      // Recibida en tienda, falta mandarla al proveedor
  | 'En proceso'      // Embarcada al proveedor
  | 'En Tienda'       // Regresó del proveedor, espera al cliente
  | 'Nota de Crédito' // El proveedor la resolvió con nota de crédito
  | 'Listo';          // Entregada al cliente (cerrada)

export interface Garantia {
  folio: string;
  cliente: string;
  direccion: string;
  telefono: string;
  fechaRecibo: string; // ISO date string
  proveedor: string;
  motivo: string;
  codigo: string;
  descripcion: string;
  cantidad: number;
  observaciones: string;
  estatus: EstatusGarantia;
  fechaEmbarque?: string; // ISO date string
  fechaEntrega?: string; // ISO date string
  avisos: number; // veces que se avisó al cliente que ya puede recoger
  ultimoAviso?: string; // ISO date string
  actualizado?: string; // ISO date string
  // Avisos automáticos por WhatsApp (los llena el Apps Script)
  aceptaWhatsapp: boolean; // el cliente aceptó recibir avisos por WhatsApp
  fechaLista?: string; // ISO: cuándo quedó En tienda o con Nota de crédito
  avisosWhatsapp?: string; // historial corto de envíos
  waUltimoId?: string;
  waUltimoEstado?: string; // enviado / entregado / leído / falló
  waError?: string;
  alertaGerencia?: string; // ISO: cuándo se avisó a gerencia
}

/** Lo que regresa el Apps Script cuando intenta mandar un WhatsApp. */
export interface ResultadoWhatsApp {
  enviado: boolean;
  aviso?: number; // número de aviso (1, 2 o 3); vacío = comprobante
  pendiente?: boolean; // fuera de horario: lo manda la revisión diaria
  cuando?: 'hoy' | 'mañana'; // cuándo sale el aviso pendiente (10:00)
  motivo?: 'sin-consentimiento' | 'ya-hoy';
  error?: string;
}

/** Garantía + resultado del WhatsApp (si se intentó mandar). */
export interface ConWhatsApp {
  garantia: Garantia;
  whatsapp?: ResultadoWhatsApp;
}

/** Datos que captura la tienda; folio, estatus y fechas los pone el sistema. */
export type NuevaGarantia = Omit<
  Garantia,
  | 'folio' | 'estatus' | 'fechaRecibo' | 'fechaEmbarque' | 'fechaEntrega' | 'avisos' | 'ultimoAviso' | 'actualizado'
  | 'fechaLista' | 'avisosWhatsapp' | 'waUltimoId' | 'waUltimoEstado' | 'waError' | 'alertaGerencia'
>;
