/**
 * =============================================================================
 * 🔒 SISTEMA DE AUTENTICACIÓN Y VERIFICACIÓN OTP (6 DÍGITOS) — LIZ DONAS
 * =============================================================================
 * Incluye:
 *   1. Filtro estricto contra correos temporales / desechables (disposable-email-domains + lista extendida).
 *   2. Registro con contraseña encriptada (bcrypt), is_verified = false y OTP criptográfico de 6 dígitos (10 min).
 *   3. Envío de correo HTML con soporte para Resend API, Nodemailer SMTP (Gmail/Outlook) y Ethereal (modo prueba).
 *   4. Verificación OTP con expiración (10 min), comparación segura y límite contra fuerza bruta (máx. 5 intentos).
 *   5. Persistencia en PostgreSQL (liz_donas_db) con respaldo automático en archivo local (server/users_store.json).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import nodemailer from 'nodemailer';
import dotenv from 'dotenv';
import { createRequire } from 'node:module';
import {
  verifyAndDeductStock,
  isStoreOpen,
  setStoreOpen,
  getStockList,
  updateProductStock,
  saveProduct,
  deleteProduct,
  getStoreSettings,
  saveStoreSettings,
  getToppingsConfig,
  saveToppingsConfig,
  getDonasUnitariasStock,
  setDonasUnitariasStock,
  getDbPool
} from './stock.js';
import {
  createOrder,
  getOrdersList,
  updateOrderStatus
} from './orders.js';
import {
  getVapidPublicKey,
  savePushSubscription,
  removePushSubscription,
  sendPushTest
} from './push.js';
import {
  listDrivers,
  createDriver,
  updateDriver,
  deleteDriver,
  getDriverByUserId,
  setDriverAvailability,
  assignOrderToDriver,
  getDriverOrders,
  updateDriverOrderStatus
} from './delivery.js';

dotenv.config();
// Si el usuario editó directamente .env.example sin renombrarlo a .env, cargarlo también automáticamente
dotenv.config({ path: '.env.example' });

const require = createRequire(import.meta.url);
const disposableDomainsList = require('disposable-email-domains');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STORE_FILE = path.join(__dirname, 'users_store.json');

const OTP_EXPIRATION_MS = 3 * 60 * 1000;        // 3 minutos exactos (180 segundos) para registro
const RESET_OTP_EXPIRATION_MS = 2 * 60 * 1000;  // 2 minutos exactos (120 segundos) para recuperar contraseña
const MAX_OTP_ATTEMPTS = 2;                     // Máximo 2 intentos fallidos consecutivos
export const PASSWORD_CHANGE_COOLDOWN_DAYS = 15; // Restricción: 15 días exactos entre cambios de contraseña
export const PASSWORD_CHANGE_COOLDOWN_MS = PASSWORD_CHANGE_COOLDOWN_DAYS * 24 * 60 * 60 * 1000;

/* =============================================================================
   1. FILTRO DE CORREOS TEMPORALES / DESECHABLES
   ============================================================================= */
const EXTRA_DISPOSABLE_DOMAINS = [
  'yopmail.com', 'yopmail.fr', 'yopmail.net', 'cool.fr.nf', 'jetable.fr.nf',
  'tempmail.com', 'temp-mail.org', 'temp-mail.io', 'tempmailo.com', 'tempail.com',
  '10minutemail.com', '10minutemail.net', '10minmail.com',
  'guerrillamail.com', 'guerrillamail.net', 'guerrillamail.org', 'sharklasers.com', 'grr.la',
  'mailinator.com', 'mailinator.net', 'trashmail.com', 'trashmail.net',
  'getnada.com', 'nada.email', 'mohmal.com', 'maildrop.cc', 'dispostable.com',
  'fakeinbox.com', 'throwawaymail.com', 'mailnesia.com', 'emailondeck.com',
  'crazymailing.com', 'burnermail.io', 'inboxbear.com', 'mailsac.com',
  'harakirimail.com', 'mytemp.email', 'tempr.email', 'dropmail.me'
];

const DISPOSABLE_SET = new Set(
  [...(Array.isArray(disposableDomainsList) ? disposableDomainsList : []), ...EXTRA_DISPOSABLE_DOMAINS]
    .map((d) => String(d).toLowerCase().trim())
);

/**
 * Valida si un correo pertenece a un dominio temporal o desechable
 */
export function checkDisposableEmail(email) {
  const clean = String(email || '').toLowerCase().trim();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  if (!emailRegex.test(clean)) {
    return { valid: false, reason: 'El formato del correo electrónico no es válido.' };
  }

  const domain = clean.split('@')[1];
  if (!domain) {
    return { valid: false, reason: 'El correo electrónico no contiene un dominio válido.' };
  }

  // Verificar el dominio exacto y también sus dominios raíz (por ej. sub.yopmail.com -> yopmail.com)
  const parts = domain.split('.');
  for (let i = 0; i <= parts.length - 2; i++) {
    const candidate = parts.slice(i).join('.');
    if (DISPOSABLE_SET.has(candidate)) {
      return {
        valid: false,
        isDisposable: true,
        domain: candidate,
        reason: `No se permiten correos temporales o desechables (@${domain}). Por favor utiliza un correo personal válido (Gmail, Outlook, Yahoo, iCloud, etc.).`
      };
    }
  }

  return { valid: true, domain };
}

/* =============================================================================
   2. CONEXIÓN A POSTGRESQL + RESPALDO LOCAL SINCRONIZADO
   ============================================================================= */
let pgPool = null;
let pgReady = false;

async function initPostgres() {
  if (pgPool) return pgReady;
  try {
    pgPool = await getDbPool();
    if (!pgPool) {
      pgReady = false;
      return false;
    }

    const client = await pgPool.connect();
    // Asegurar que las columnas de verificación OTP y cooldown existan en la tabla usuarios
    await client.query(`
      ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS correo_verificado BOOLEAN DEFAULT FALSE;
      ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS codigo_verificacion VARCHAR(10);
      ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS codigo_expira_en TIMESTAMP;
      ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS intentos_codigo INTEGER DEFAULT 0;
      ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS ultimo_cambio_contrasena TIMESTAMP;
    `);
    client.release();
    pgReady = true;
    console.log('✅ [Auth OTP] Conectado a PostgreSQL (liz_donas_db -> tabla usuarios).');
  } catch (err) {
    pgReady = false;
    console.warn('ℹ️ [Auth OTP] Usando almacén local sincronizado (server/users_store.json).');
  }
  return pgReady;
}

function readLocalUsers() {
  try {
    if (fs.existsSync(STORE_FILE)) {
      return JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    }
  } catch (e) {}
  return {};
}

function writeLocalUsers(data) {
  try {
    fs.writeFileSync(STORE_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch (e) {}
}

export async function getUserByEmail(email) {
  const cleanEmail = String(email || '').toLowerCase().trim();
  await initPostgres();

  if (pgReady && pgPool) {
    try {
      const res = await pgPool.query(
        `SELECT id, nombre,
                correo AS email,
                contrasena_encriptada AS password_hash,
                rol,
                correo_verificado AS is_verified,
                codigo_verificacion AS otp_code,
                codigo_expira_en AS otp_expires_at,
                intentos_codigo AS otp_attempts,
                ultimo_cambio_contrasena AS password_changed_at,
                activo
         FROM usuarios WHERE LOWER(correo) = $1 LIMIT 1`,
        [cleanEmail]
      );
      if (res.rows.length > 0) return res.rows[0];
    } catch (e) {
      console.warn('[Auth OTP] Error consultando PG:', e.message);
    }
  }

  const store = readLocalUsers();
  return store[cleanEmail] || null;
}

async function upsertUserRecord(user) {
  const cleanEmail = String(user.email || '').toLowerCase().trim();
  const store = readLocalUsers();
  const existing = store[cleanEmail] || {};
  const passwordChangedAt = user.password_changed_at !== undefined
    ? user.password_changed_at
    : (existing.password_changed_at || null);

  store[cleanEmail] = {
    ...existing,
    ...user,
    email: cleanEmail,
    password_changed_at: passwordChangedAt,
    updated_at: new Date().toISOString()
  };
  writeLocalUsers(store);

  await initPostgres();
  if (pgReady && pgPool) {
    try {
      await pgPool.query(
        `INSERT INTO usuarios (id, nombre, correo, contrasena_encriptada, rol, correo_verificado, codigo_verificacion, codigo_expira_en, intentos_codigo, ultimo_cambio_contrasena, activo, actualizado_en)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, TRUE, CURRENT_TIMESTAMP)
         ON CONFLICT (correo) DO UPDATE SET
           nombre = EXCLUDED.nombre,
           contrasena_encriptada = EXCLUDED.contrasena_encriptada,
           correo_verificado = EXCLUDED.correo_verificado,
           codigo_verificacion = EXCLUDED.codigo_verificacion,
           codigo_expira_en = EXCLUDED.codigo_expira_en,
           intentos_codigo = EXCLUDED.intentos_codigo,
           ultimo_cambio_contrasena = EXCLUDED.ultimo_cambio_contrasena,
           actualizado_en = CURRENT_TIMESTAMP`,
        [
          user.id,
          user.nombre,
          cleanEmail,
          user.password_hash,
          user.rol || 'cliente_regular',
          Boolean(user.is_verified),
          user.otp_code,
          user.otp_expires_at ? new Date(user.otp_expires_at) : null,
          Number(user.otp_attempts || 0),
          passwordChangedAt ? new Date(passwordChangedAt) : null
        ]
      );
    } catch (e) {
      console.warn('[Auth OTP] Error guardando en PG:', e.message);
    }
  }
}

async function deleteUserRecord(email) {
  const cleanEmail = String(email || '').toLowerCase().trim();
  const store = readLocalUsers();
  if (store[cleanEmail]) {
    delete store[cleanEmail];
    writeLocalUsers(store);
  }

  await initPostgres();
  if (pgReady && pgPool) {
    try {
      await pgPool.query('DELETE FROM usuarios WHERE LOWER(correo) = $1', [cleanEmail]);
    } catch (e) {
      console.warn('[Auth] Error eliminando usuario en PG:', e.message);
    }
  }
}

export function getPasswordCooldownStatus(user) {
  if (!user || !user.password_changed_at) {
    return { canChange: true, remainingDays: 0, remainingHours: 0 };
  }
  const lastChangedMs = new Date(user.password_changed_at).getTime();
  if (isNaN(lastChangedMs)) {
    return { canChange: true, remainingDays: 0, remainingHours: 0 };
  }
  const elapsedMs = Date.now() - lastChangedMs;
  if (elapsedMs >= PASSWORD_CHANGE_COOLDOWN_MS) {
    return { canChange: true, remainingDays: 0, remainingHours: 0 };
  }
  const remainingMs = PASSWORD_CHANGE_COOLDOWN_MS - elapsedMs;
  const remainingHours = Math.max(1, Math.ceil(remainingMs / (1000 * 60 * 60)));
  const remainingDays = Math.max(1, Math.ceil(remainingMs / (1000 * 60 * 60 * 24)));
  return {
    canChange: false,
    remainingDays,
    remainingHours,
    message: remainingDays > 1
      ? `Solo puedes cambiar tu contraseña una vez cada 15 días. Podrás cambiarla nuevamente en ${remainingDays} días.`
      : `Solo puedes cambiar tu contraseña una vez cada 15 días. Podrás cambiarla nuevamente en unas ${remainingHours} horas.`
  };
}

/* =============================================================================
   3. GENERACIÓN DE CÓDIGO OTP CRIPTOGRÁFICO DE 6 DÍGITOS
   ============================================================================= */
export function generateSixDigitOtp() {
  // Genera un número entero criptográficamente seguro entre 100000 y 999999
  return crypto.randomInt(100000, 1000000).toString();
}

function safeCompareOtp(a, b) {
  const strA = String(a || '').trim();
  const strB = String(b || '').trim();
  if (strA.length !== 6 || strB.length !== 6) return false;
  return crypto.timingSafeEqual(Buffer.from(strA), Buffer.from(strB));
}

/* =============================================================================
   4. ENVÍO DE CORREO ELECTRÓNICO (Resend / Nodemailer SMTP / Ethereal Test)
   ============================================================================= */
let cachedEtherealTransport = null;

async function getMailTransporter() {
  const smtpUser = (process.env.SMTP_USER || '').trim();
  const smtpPass = (process.env.SMTP_PASS || '').trim();
  const isPlaceholder =
    !smtpUser ||
    !smtpPass ||
    smtpUser === 'tucorreo@gmail.com' ||
    smtpPass === 'xxxx_xxxx_xxxx_xxxx' ||
    smtpPass.includes('xxxx');

  // Opción A: Si el usuario configuró su correo real y Contraseña de Aplicación en .env
  if (process.env.SMTP_HOST && !isPlaceholder) {
    return {
      mode: 'smtp',
      transporter: nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 587),
        secure: Number(process.env.SMTP_PORT) === 465,
        auth: {
          user: smtpUser,
          pass: smtpPass.replace(/[^a-zA-Z0-9]/g, '').toLowerCase()
        }
      })
    };
  }

  // Opción B: Buzón de prueba real automático con Ethereal (sin configurar nada, genera vista previa web del correo enviado)
  if (!cachedEtherealTransport) {
    const testAccount = await nodemailer.createTestAccount();
    cachedEtherealTransport = nodemailer.createTransport({
      host: testAccount.smtp.host,
      port: testAccount.smtp.port,
      secure: testAccount.smtp.secure,
      auth: {
        user: testAccount.user,
        pass: testAccount.pass
      }
    });
  }
  return { mode: 'ethereal', transporter: cachedEtherealTransport };
}

export async function sendOtpEmail({ email, nombre, otpCode }) {
  const htmlBody = `
    <div style="font-family:'Poppins',Arial,sans-serif;max-width:520px;margin:0 auto;background:#fffaf5;border:2px solid #f3e1d3;border-radius:20px;overflow:hidden">
      <div style="background:linear-gradient(135deg,#ff7eaa,#e4588b);padding:24px;text-align:center;color:#ffffff">
        <h1 style="margin:0;font-size:24px;letter-spacing:0.5px">🍩 Liz Donas</h1>
        <p style="margin:6px 0 0;font-size:14px;opacity:0.95">Verificación de seguridad de tu cuenta</p>
      </div>
      <div style="padding:28px 24px;color:#2c1810">
        <p style="font-size:16px;margin-top:0">¡Hola, <strong>${nombre}</strong>!</p>
        <p style="font-size:14px;line-height:1.6;color:#5a3e31">
          Gracias por registrarte en <strong>Liz Donas</strong>. Para verificar tu correo electrónico y activar tu cuenta, ingresa el siguiente código de 6 dígitos:
        </p>
        <div style="margin:24px 0;padding:18px;background:#ffffff;border:2px dashed #ff7eaa;border-radius:14px;text-align:center">
          <span style="font-size:34px;font-weight:800;letter-spacing:10px;color:#3d1e12;font-family:monospace">${otpCode}</span>
        </div>
        <p style="font-size:13px;color:#7a5a4a;text-align:center;margin-bottom:0">
          ⏳ Este código expira en <strong>3 minutos</strong>.<br>
          Si no solicitaste crear esta cuenta, puedes ignorar este mensaje.
        </p>
      </div>
    </div>
  `;

  // Siempre mostrar también en la terminal de desarrollo para facilitar pruebas
  console.log('\n============================================================');
  console.log(`📧 [OTP ENVIADO] Para: ${email} (${nombre})`);
  console.log(`🔑 CÓDIGO DE 6 DÍGITOS: ${otpCode} (Expira en 3 minutos)`);
  console.log('============================================================\n');

  // 1. Si hay RESEND_API_KEY configurada en .env, usar la API oficial de Resend
  if (process.env.RESEND_API_KEY) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM || 'Liz Donas <onboarding@resend.dev>',
        to: [email],
        subject: `${otpCode} es tu código de verificación de Liz Donas`,
        html: htmlBody
      })
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error('Error enviando correo vía Resend: ' + errText);
    }
    return { provider: 'resend', previewUrl: null };
  }

  // 2. Enviar mediante Nodemailer (SMTP real o buzón Ethereal)
  try {
    const { mode, transporter } = await getMailTransporter();
    const info = await transporter.sendMail({
      from: process.env.EMAIL_FROM || '"Liz Donas 🍩" <lizdonas2@gmail.com>',
      to: email,
      subject: `${otpCode} es tu código de verificación de Liz Donas`,
      text: `Hola ${nombre}, tu código de verificación de Liz Donas es: ${otpCode}. Expira en 3 minutos.`,
      html: htmlBody
    });

    const previewUrl = mode === 'ethereal' ? nodemailer.getTestMessageUrl(info) : null;
    if (previewUrl) {
      console.log(`📬 Vista previa del correo en navegador (Ethereal): ${previewUrl}\n`);
    }
    return { provider: mode, previewUrl };
  } catch (err) {
    console.warn('⚠️ [Auth OTP] Aviso de transporte de correo:', err.message);
    return { provider: 'console-fallback', previewUrl: null };
  }
}

export async function sendPasswordResetOtpEmail({ email, nombre, otpCode }) {
  const htmlBody = `
    <div style="font-family:'Poppins',Arial,sans-serif;max-width:520px;margin:0 auto;background:#fffaf5;border:2px solid #f3e1d3;border-radius:20px;overflow:hidden">
      <div style="background:linear-gradient(135deg,#3a1d10,#5a3220);padding:24px;text-align:center;color:#ffffff">
        <h1 style="margin:0;font-size:24px;letter-spacing:0.5px">🍩 Liz Donas</h1>
        <p style="margin:6px 0 0;font-size:14px;opacity:0.95">Recuperación de contraseña</p>
      </div>
      <div style="padding:28px 24px;color:#2c1810">
        <p style="font-size:16px;margin-top:0">¡Hola, <strong>${nombre}</strong>!</p>
        <p style="font-size:14px;line-height:1.6;color:#5a3e31">
          Recibimos una solicitud para restablecer la contraseña de tu cuenta en <strong>Liz Donas</strong>. Usa el siguiente código de 6 dígitos:
        </p>
        <div style="margin:24px 0;padding:18px;background:#ffffff;border:2px dashed #1fbdb2;border-radius:14px;text-align:center">
          <span style="font-size:34px;font-weight:800;letter-spacing:10px;color:#3d1e12;font-family:monospace">${otpCode}</span>
        </div>
        <p style="font-size:13px;color:#7a5a4a;text-align:center;margin-bottom:0">
          ⏳ Este código de recuperación expira en <strong>2 minutos</strong>.<br>
          Si no solicitaste cambiar tu contraseña, ignora este correo y tu cuenta seguirá segura.
        </p>
      </div>
    </div>
  `;

  console.log('\n============================================================');
  console.log(`🔐 [OTP RECUPERACIÓN] Para: ${email} (${nombre})`);
  console.log(`🔑 CÓDIGO DE 6 DÍGITOS: ${otpCode} (Expira en 2 minutos)`);
  console.log('============================================================\n');

  if (process.env.RESEND_API_KEY) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM || 'Liz Donas <onboarding@resend.dev>',
        to: [email],
        subject: `${otpCode} es tu código para recuperar tu contraseña en Liz Donas`,
        html: htmlBody
      })
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error('Error enviando correo vía Resend: ' + errText);
    }
    return { provider: 'resend', previewUrl: null };
  }

  try {
    const { mode, transporter } = await getMailTransporter();
    const info = await transporter.sendMail({
      from: process.env.EMAIL_FROM || '"Liz Donas 🍩" <lizdonas2@gmail.com>',
      to: email,
      subject: `${otpCode} es tu código para recuperar tu contraseña en Liz Donas`,
      text: `Hola ${nombre}, tu código para restablecer tu contraseña en Liz Donas es: ${otpCode}. Expira en 2 minutos.`,
      html: htmlBody
    });

    const previewUrl = mode === 'ethereal' ? nodemailer.getTestMessageUrl(info) : null;
    if (previewUrl) {
      console.log(`📬 Vista previa del correo en navegador (Ethereal): ${previewUrl}\n`);
    }
    return { provider: mode, previewUrl };
  } catch (err) {
    console.warn('⚠️ [Auth OTP Reset] Aviso de transporte de correo:', err.message);
    return { provider: 'console-fallback', previewUrl: null };
  }
}

/* =============================================================================
   5. CONTROLADORES DE ENDPOINTS (/api/auth/*)
   ============================================================================= */

/**
 * POST /api/auth/register
 * Body: { name, email, password }
 */
export async function handleRegister(body) {
  const name = String(body?.name || '').trim();
  const email = String(body?.email || '').toLowerCase().trim();
  const password = String(body?.password || '');

  if (!name || name.length < 2) {
    return { status: 400, data: { ok: false, error: 'Por favor ingresa tu nombre y apellido.' } };
  }
  if (!password || password.length < 6) {
    return { status: 400, data: { ok: false, error: 'La contraseña debe tener al menos 6 caracteres.' } };
  }

  // 1. Filtro de correos temporales/desechables
  const emailCheck = checkDisposableEmail(email);
  if (!emailCheck.valid) {
    return {
      status: 400,
      data: {
        ok: false,
        code: emailCheck.isDisposable ? 'DISPOSABLE_EMAIL_BLOCKED' : 'INVALID_EMAIL',
        error: emailCheck.reason
      }
    };
  }

  // 2. Verificar si el usuario ya existe y ya está verificado
  const existing = await getUserByEmail(email);
  if (existing && existing.is_verified) {
    return {
      status: 409,
      data: {
        ok: false,
        code: 'EMAIL_ALREADY_REGISTERED',
        error: 'Este correo electrónico ya está registrado y verificado. Por favor inicia sesión.'
      }
    };
  }

  // 3. Generar código OTP de 6 dígitos con expiración de 10 minutos y encriptar contraseña
  const otpCode = generateSixDigitOtp();
  const otpExpiresAt = new Date(Date.now() + OTP_EXPIRATION_MS).toISOString();
  const passwordHash = await bcrypt.hash(password, 10);

  const userRecord = {
    id: existing?.id || ('u_' + Date.now()),
    nombre: name,
    email: email,
    password_hash: passwordHash,
    rol: email.includes('vip') ? 'cliente_vip' : 'cliente_regular',
    is_verified: false,
    otp_code: otpCode,
    otp_expires_at: otpExpiresAt,
    otp_attempts: 0
  };

  await upsertUserRecord(userRecord);

  // 4. Enviar correo con el código de 6 dígitos
  const mailResult = await sendOtpEmail({ email, nombre: name, otpCode });

  return {
    status: 201,
    data: {
      ok: true,
      message: `Hemos enviado un código de verificación de 6 dígitos a ${email}. Tienes 3 minutos para ingresarlo.`,
      email: email,
      expiresInSeconds: 180,
      mailProvider: mailResult.provider,
      previewUrl: mailResult.previewUrl || null
    }
  };
}

/**
 * POST /api/auth/verify-otp
 * Body: { email, code }
 */
export async function handleVerifyOtp(body) {
  const email = String(body?.email || '').toLowerCase().trim();
  const code = String(body?.code || '').replace(/\s+/g, '');

  if (!email || !/^\d{6}$/.test(code)) {
    return {
      status: 400,
      data: { ok: false, error: 'Debes proporcionar tu correo y un código numérico válido de 6 dígitos.' }
    };
  }

  const user = await getUserByEmail(email);
  if (!user) {
    return {
      status: 404,
      data: { ok: false, error: 'No encontramos un registro pendiente para este correo electrónico.' }
    };
  }

  if (user.is_verified) {
    return {
      status: 200,
      data: {
        ok: true,
        alreadyVerified: true,
        message: 'Tu cuenta ya estaba verificada.',
        user: {
          id: user.id,
          name: user.nombre,
          email: user.email,
          role: user.rol === 'cliente_vip' ? 'vip' : 'regular',
          is_verified: true
        }
      }
    };
  }

  // 1. Limitar intentos fallidos consecutivos (Protección contra fuerza bruta)
  const attempts = Number(user.otp_attempts || 0);
  if (attempts >= MAX_OTP_ATTEMPTS) {
    return {
      status: 429,
      data: {
        ok: false,
        code: 'TOO_MANY_ATTEMPTS',
        error: `Demasiados intentos fallidos (${MAX_OTP_ATTEMPTS}/${MAX_OTP_ATTEMPTS}). Por seguridad, este código fue bloqueado. Haz clic en "Reenviar código" para generar uno nuevo.`
      }
    };
  }

  // 2. Validar que exista un código activo y no haya expirado (10 minutos)
  if (!user.otp_code || !user.otp_expires_at) {
    return {
      status: 400,
      data: { ok: false, error: 'No hay un código activo para esta cuenta. Solicita un nuevo código.' }
    };
  }

  const expiresAtMs = new Date(user.otp_expires_at).getTime();
  if (Date.now() > expiresAtMs) {
    return {
      status: 410,
      data: {
        ok: false,
        code: 'OTP_EXPIRED',
        error: 'El código de 6 dígitos ha expirado (pasaron los 3 minutos). Haz clic en "Reenviar código".'
      }
    };
  }

  // 3. Validar que el código de 6 dígitos sea correcto
  const isMatch = safeCompareOtp(code, user.otp_code);
  if (!isMatch) {
    const newAttempts = attempts + 1;
    const remaining = Math.max(0, MAX_OTP_ATTEMPTS - newAttempts);
    await upsertUserRecord({
      ...user,
      otp_attempts: newAttempts
    });

    return {
      status: 401,
      data: {
        ok: false,
        code: 'INVALID_OTP',
        remainingAttempts: remaining,
        error: remaining > 0
          ? `Código incorrecto. Te queda ${remaining} intento antes de que se bloquee.`
          : 'Has agotado tus 2 intentos. Haz clic en "Reenviar código" para generar uno nuevo.'
      }
    };
  }

  // 4. ¡Todo correcto! Cambiar is_verified = true y limpiar el código temporal
  await upsertUserRecord({
    ...user,
    is_verified: true,
    otp_code: null,
    otp_expires_at: null,
    otp_attempts: 0
  });

  return {
    status: 200,
    data: {
      ok: true,
      message: '¡Correo verificado exitosamente! Tu cuenta ya está activa.',
      user: {
        id: user.id,
        name: user.nombre,
        email: user.email,
        role: user.rol === 'cliente_vip' ? 'vip' : 'regular',
        is_verified: true
      }
    }
  };
}

/**
 * POST /api/auth/resend-otp
 * Body: { email }
 */
export async function handleResendOtp(body) {
  const email = String(body?.email || '').toLowerCase().trim();
  if (!email) {
    return { status: 400, data: { ok: false, error: 'Ingresa tu correo electrónico.' } };
  }

  const user = await getUserByEmail(email);
  if (!user) {
    return { status: 404, data: { ok: false, error: 'No encontramos una cuenta asociada a este correo.' } };
  }
  if (user.is_verified) {
    return { status: 400, data: { ok: false, error: 'Esta cuenta ya está verificada. Puedes iniciar sesión.' } };
  }

  const otpCode = generateSixDigitOtp();
  const otpExpiresAt = new Date(Date.now() + OTP_EXPIRATION_MS).toISOString();

  await upsertUserRecord({
    ...user,
    otp_code: otpCode,
    otp_expires_at: otpExpiresAt,
    otp_attempts: 0
  });

  const mailResult = await sendOtpEmail({ email, nombre: user.nombre, otpCode });

  return {
    status: 200,
    data: {
      ok: true,
      message: `Se envió un nuevo código de 6 dígitos a ${email} (válido por 3 minutos).`,
      expiresInSeconds: 180,
      mailProvider: mailResult.provider,
      previewUrl: mailResult.previewUrl || null
    }
  };
}

/**
 * POST /api/auth/login
 * Body: { email, password }
 */
export async function handleLogin(body) {
  const email = String(body?.email || '').toLowerCase().trim();
  const password = String(body?.password || '');

  if (!email || !password) {
    return { status: 400, data: { ok: false, error: 'Ingresa tu correo y contraseña.' } };
  }

  const user = await getUserByEmail(email);
  if (!user) {
    return {
      status: 401,
      data: { ok: false, error: 'Correo o contraseña incorrectos, o aún no te has registrado.' }
    };
  }

  const validPass = await bcrypt.compare(password, user.password_hash);
  if (!validPass) {
    return {
      status: 401,
      data: { ok: false, error: 'Contraseña incorrecta.' }
    };
  }

  // Si el usuario se registró pero no ha verificado su OTP, enviarle uno nuevo y pedirle verificación
  if (!user.is_verified) {
    const otpCode = generateSixDigitOtp();
    const otpExpiresAt = new Date(Date.now() + OTP_EXPIRATION_MS).toISOString();
    await upsertUserRecord({
      ...user,
      otp_code: otpCode,
      otp_expires_at: otpExpiresAt,
      otp_attempts: 0
    });
    const mailResult = await sendOtpEmail({ email, nombre: user.nombre, otpCode });

    return {
      status: 403,
      data: {
        ok: false,
        code: 'EMAIL_NOT_VERIFIED',
        email: user.email,
        previewUrl: mailResult.previewUrl || null,
        error: 'Tu cuenta aún no ha sido verificada. Te acabamos de enviar un nuevo código de 6 dígitos a tu correo.'
      }
    };
  }

  let mappedRole = 'regular';
  let driverProfile = null;
  if (user.rol === 'admin') mappedRole = 'admin';
  else if (user.rol === 'cliente_vip') mappedRole = 'vip';
  else if (user.rol === 'delivery') {
    mappedRole = 'delivery';
    driverProfile = await getDriverByUserId(user.id);
  }

  return {
    status: 200,
    data: {
      ok: true,
      message: `¡Bienvenido de nuevo, ${user.nombre}!`,
      user: {
        id: user.id,
        name: user.nombre,
        email: user.email,
        role: mappedRole,
        driver: driverProfile,
        is_verified: true
      }
    }
  };
}

/**
 * POST /api/auth/forgot-password
 * Body: { email }
 * Solicita un código OTP de 6 dígitos con expiración de 2 minutos para recuperar contraseña
 */
export async function handleForgotPassword(body) {
  const email = String(body?.email || '').toLowerCase().trim();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  if (!email || !emailRegex.test(email)) {
    return {
      status: 400,
      data: { ok: false, error: 'Por favor ingresa un correo electrónico válido.' }
    };
  }

  const user = await getUserByEmail(email);
  if (!user) {
    return {
      status: 404,
      data: { ok: false, error: 'No existe ninguna cuenta registrada con este correo electrónico.' }
    };
  }

  const otpCode = generateSixDigitOtp();
  const otpExpiresAt = new Date(Date.now() + RESET_OTP_EXPIRATION_MS).toISOString();

  await upsertUserRecord({
    ...user,
    otp_code: otpCode,
    otp_expires_at: otpExpiresAt,
    otp_attempts: 0
  });

  const mailResult = await sendPasswordResetOtpEmail({
    email: user.email,
    nombre: user.nombre,
    otpCode
  });

  return {
    status: 200,
    data: {
      ok: true,
      email: user.email,
      expiresInSeconds: 120,
      previewUrl: mailResult.previewUrl || null,
      message: `Enviamos un código de 6 dígitos a ${user.email}. Tienes 2 minutos para usarlo.`
    }
  };
}

/**
 * POST /api/auth/verify-reset-otp
 * Body: { email, code }
 * Paso intermedio: Verifica PRIMERO el código OTP de 6 dígitos (expiración 2 min, máx. 2 intentos)
 * antes de mostrar el formulario para escribir la nueva contraseña.
 */
export async function handleVerifyResetOtp(body) {
  const email = String(body?.email || '').toLowerCase().trim();
  const code = String(body?.code || '').replace(/\s+/g, '');

  if (!email || !/^\d{6}$/.test(code)) {
    return {
      status: 400,
      data: { ok: false, error: 'Debes proporcionar tu correo y el código numérico de 6 dígitos.' }
    };
  }

  const user = await getUserByEmail(email);
  if (!user) {
    return {
      status: 404,
      data: { ok: false, error: 'No encontramos ninguna cuenta asociada a este correo.' }
    };
  }

  // 1. Limitar intentos fallidos consecutivos (Máximo 2 intentos)
  const attempts = Number(user.otp_attempts || 0);
  if (attempts >= MAX_OTP_ATTEMPTS) {
    return {
      status: 429,
      data: {
        ok: false,
        code: 'TOO_MANY_ATTEMPTS',
        remainingAttempts: 0,
        error: `Demasiados intentos fallidos (${MAX_OTP_ATTEMPTS}/${MAX_OTP_ATTEMPTS}). Haz clic en "Reenviar código" para recibir uno nuevo.`
      }
    };
  }

  // 2. Verificar que exista un código activo y no haya expirado (2 minutos)
  if (!user.otp_code || !user.otp_expires_at) {
    return {
      status: 400,
      data: { ok: false, error: 'No hay un código de recuperación activo. Solicita uno nuevo.' }
    };
  }

  const expiresAtMs = new Date(user.otp_expires_at).getTime();
  if (Date.now() > expiresAtMs) {
    return {
      status: 410,
      data: {
        ok: false,
        code: 'OTP_EXPIRED',
        error: 'El código de recuperación ha expirado (pasaron los 2 minutos). Haz clic en "Reenviar código".'
      }
    };
  }

  // 3. Comparar el código de 6 dígitos de forma segura
  const isMatch = safeCompareOtp(code, user.otp_code);
  if (!isMatch) {
    const newAttempts = attempts + 1;
    const remaining = Math.max(0, MAX_OTP_ATTEMPTS - newAttempts);
    await upsertUserRecord({
      ...user,
      otp_attempts: newAttempts
    });

    return {
      status: 401,
      data: {
        ok: false,
        code: 'INVALID_OTP',
        remainingAttempts: remaining,
        error: remaining > 0
          ? `Código incorrecto. Te queda ${remaining} intento antes de tener que pedir otro código.`
          : 'Has agotado tus 2 intentos. Haz clic en "Reenviar código" para recibir uno nuevo.'
      }
    };
  }

  // 4. Código válido: dar margen de 5 minutos para que el usuario escriba su nueva contraseña con calma
  const extendedExpiry = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  await upsertUserRecord({
    ...user,
    otp_expires_at: extendedExpiry,
    otp_attempts: 0
  });

  return {
    status: 200,
    data: {
      ok: true,
      message: '¡Código verificado correctamente! Ahora escribe tu nueva contraseña.'
    }
  };
}

/**
 * POST /api/auth/reset-password
 * Body: { email, code, newPassword }
 * Verifica el código OTP, encripta la nueva contraseña con bcrypt y actualiza en PostgreSQL
 */
export async function handleResetPassword(body) {
  const email = String(body?.email || '').toLowerCase().trim();
  const code = String(body?.code || '').replace(/\s+/g, '');
  const newPassword = String(body?.newPassword || '');

  if (!email || !/^\d{6}$/.test(code)) {
    return {
      status: 400,
      data: { ok: false, error: 'Debes verificar primero el código numérico de 6 dígitos.' }
    };
  }

  if (!newPassword || newPassword.length < 6) {
    return {
      status: 400,
      data: { ok: false, error: 'La nueva contraseña debe tener al menos 6 caracteres.' }
    };
  }

  const user = await getUserByEmail(email);
  if (!user) {
    return {
      status: 404,
      data: { ok: false, error: 'No encontramos ninguna cuenta asociada a este correo.' }
    };
  }

  // 1. Limitar intentos fallidos consecutivos (Máx. 2 intentos)
  const attempts = Number(user.otp_attempts || 0);
  if (attempts >= MAX_OTP_ATTEMPTS) {
    return {
      status: 429,
      data: {
        ok: false,
        code: 'TOO_MANY_ATTEMPTS',
        remainingAttempts: 0,
        error: 'Demasiados intentos fallidos. Por seguridad el código fue bloqueado; solicita uno nuevo.'
      }
    };
  }

  // 2. Verificar que exista un código activo y no haya expirado
  if (!user.otp_code || !user.otp_expires_at) {
    return {
      status: 400,
      data: { ok: false, error: 'No hay un código de recuperación activo. Solicita uno nuevo.' }
    };
  }

  const expiresAtMs = new Date(user.otp_expires_at).getTime();
  if (Date.now() > expiresAtMs) {
    return {
      status: 410,
      data: {
        ok: false,
        code: 'OTP_EXPIRED',
        error: 'El código de recuperación ha expirado. Solicita otro código.'
      }
    };
  }

  // 3. Comparar el código de 6 dígitos de forma segura
  const isMatch = safeCompareOtp(code, user.otp_code);
  if (!isMatch) {
    const newAttempts = attempts + 1;
    const remaining = Math.max(0, MAX_OTP_ATTEMPTS - newAttempts);
    await upsertUserRecord({
      ...user,
      otp_attempts: newAttempts
    });

    return {
      status: 401,
      data: {
        ok: false,
        code: 'INVALID_OTP',
        remainingAttempts: remaining,
        error: remaining > 0
          ? `Código incorrecto. Te queda ${remaining} intento.`
          : 'Has agotado tus 2 intentos. Solicita un nuevo código.'
      }
    };
  }

  // 3.5. Restricción de seguridad: Solo 1 cambio de contraseña cada 15 días
  const cooldown = getPasswordCooldownStatus(user);
  if (!cooldown.canChange) {
    return {
      status: 429,
      data: {
        ok: false,
        code: 'PASSWORD_COOLDOWN_ACTIVE',
        remainingDays: cooldown.remainingDays,
        remainingHours: cooldown.remainingHours,
        error: cooldown.message
      }
    };
  }

  // 4. Encriptar nueva contraseña con bcrypt, actualizar en PostgreSQL y limpiar OTP
  const newPasswordHash = await bcrypt.hash(newPassword, 10);
  const nowIso = new Date().toISOString();
  await upsertUserRecord({
    ...user,
    password_hash: newPasswordHash,
    password_changed_at: nowIso,
    is_verified: true,
    otp_code: null,
    otp_expires_at: null,
    otp_attempts: 0
  });

  return {
    status: 200,
    data: {
      ok: true,
      message: '¡Tu contraseña ha sido actualizada exitosamente! Ya puedes iniciar sesión.'
    }
  };
}

/**
 * POST /api/auth/change-password
 * Body: { email, currentPassword, newPassword }
 * Permite al usuario conectado cambiar su contraseña respetando la regla de 1 cambio cada 15 días
 */
export async function handleChangePassword(body) {
  const email = String(body?.email || '').toLowerCase().trim();
  const currentPassword = String(body?.currentPassword || '');
  const newPassword = String(body?.newPassword || '');

  if (!email || !currentPassword || !newPassword) {
    return {
      status: 400,
      data: { ok: false, error: 'Debes ingresar tu contraseña actual y la nueva contraseña.' }
    };
  }

  if (newPassword.length < 6) {
    return {
      status: 400,
      data: { ok: false, error: 'La nueva contraseña debe tener al menos 6 caracteres.' }
    };
  }

  if (currentPassword === newPassword) {
    return {
      status: 400,
      data: { ok: false, error: 'La nueva contraseña no puede ser idéntica a la anterior.' }
    };
  }

  const user = await getUserByEmail(email);
  if (!user) {
    return {
      status: 404,
      data: { ok: false, error: 'No se encontró la cuenta de usuario.' }
    };
  }

  const validPass = await bcrypt.compare(currentPassword, user.password_hash);
  if (!validPass) {
    return {
      status: 401,
      data: { ok: false, error: 'La contraseña actual no es correcta.' }
    };
  }

  // Verificar la regla de 15 días
  const cooldown = getPasswordCooldownStatus(user);
  if (!cooldown.canChange) {
    return {
      status: 429,
      data: {
        ok: false,
        code: 'PASSWORD_COOLDOWN_ACTIVE',
        remainingDays: cooldown.remainingDays,
        remainingHours: cooldown.remainingHours,
        error: cooldown.message
      }
    };
  }

  const newHash = await bcrypt.hash(newPassword, 10);
  const nowIso = new Date().toISOString();

  await upsertUserRecord({
    ...user,
    password_hash: newHash,
    password_changed_at: nowIso
  });

  return {
    status: 200,
    data: {
      ok: true,
      message: '¡Contraseña actualizada exitosamente! Podrás volver a cambiarla dentro de 15 días.'
    }
  };
}

/**
 * POST /api/auth/delete-account
 * Body: { email, password }
 * Permite al usuario eliminar su cuenta, correo y usuario permanentemente de PostgreSQL y almacén local
 */
export async function handleDeleteAccount(body) {
  const email = String(body?.email || '').toLowerCase().trim();

  if (!email) {
    return {
      status: 400,
      data: { ok: false, error: 'Debes indicar el correo de la cuenta a eliminar.' }
    };
  }

  // Bloqueo de seguridad: No se puede eliminar la cuenta maestra admin
  if (email === 'admin') {
    return {
      status: 403,
      data: { ok: false, error: 'La cuenta maestra de Administrador no puede ser eliminada.' }
    };
  }

  const user = await getUserByEmail(email);
  if (!user) {
    return {
      status: 404,
      data: { ok: false, error: 'No se encontró ninguna cuenta registrada con este correo.' }
    };
  }

  if (user.rol === 'admin') {
    return {
      status: 403,
      data: { ok: false, error: 'No se permite eliminar cuentas con rol de Administrador.' }
    };
  }

  await deleteUserRecord(email);

  return {
    status: 200,
    data: {
      ok: true,
      message: 'Tu cuenta y todos tus datos personales han sido eliminados permanentemente de Liz Donas.'
    }
  };
}

/**
 * POST /api/auth/cooldown-status
 * Body: { email }
 * Consulta si el usuario puede cambiar su contraseña o cuántos días le quedan
 */
export async function handleGetPasswordCooldown(body) {
  const email = String(body?.email || '').toLowerCase().trim();
  if (!email) {
    return { status: 400, data: { ok: false, error: 'Debes proporcionar tu correo.' } };
  }

  const user = await getUserByEmail(email);
  if (!user) {
    return { status: 404, data: { ok: false, error: 'Usuario no encontrado.' } };
  }

  const cooldown = getPasswordCooldownStatus(user);
  return {
    status: 200,
    data: {
      ok: true,
      canChange: cooldown.canChange,
      remainingDays: cooldown.remainingDays,
      remainingHours: cooldown.remainingHours,
      password_changed_at: user.password_changed_at || null,
      message: cooldown.message || 'Puedes cambiar tu contraseña.'
    }
  };
}

/* =============================================================================
   6. MIDDLEWARE HTTP PARA VITE DEV SERVER Y NODE.JS
   ============================================================================= */
function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 6e6) req.destroy();
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('JSON inválido'));
      }
    });
    req.on('error', reject);
  });
}

function buildMultipartBody(fields, fileField, filename, mimeType, fileBuffer) {
  const boundary = '----LizDonasUpload' + Date.now() + Math.random().toString(36).slice(2);
  const parts = [];
  for (const [k, v] of Object.entries(fields || {})) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${fileField}"; filename="${filename}"\r\nContent-Type: ${mimeType}\r\n\r\n`));
  parts.push(fileBuffer);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return { boundary, body: Buffer.concat(parts) };
}

async function handleUploadProof(body) {
  try {
    const dataUrl = String((body && body.imageDataUrl) || '');
    const match = dataUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,(.+)$/i);
    if (!match) return { ok: false, error: 'Formato de imagen inválido.' };

    const mimeType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
    const ext = mimeType === 'image/png' ? 'png' : (mimeType === 'image/webp' ? 'webp' : 'jpg');
    const filename = 'comprobante_' + Date.now() + '.' + ext;
    const fileBuffer = Buffer.from(match[2], 'base64');

    const providers = [
      {
        name: 'litterbox',
        url: 'https://litterbox.catbox.moe/resources/internals/api.php',
        fields: { reqtype: 'fileupload', time: '72h' },
        fileField: 'fileToUpload'
      },
      {
        name: 'uguu',
        url: 'https://uguu.se/upload?output=text',
        fields: {},
        fileField: 'files[]'
      },
      {
        name: 'catbox',
        url: 'https://catbox.moe/user/api.php',
        fields: { reqtype: 'fileupload' },
        fileField: 'fileToUpload'
      }
    ];

    for (const p of providers) {
      try {
        const { boundary, body: mpBody } = buildMultipartBody(p.fields, p.fileField, filename, mimeType, fileBuffer);
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 9000);
        const res = await fetch(p.url, {
          method: 'POST',
          headers: {
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
            'Content-Length': String(mpBody.length),
            'User-Agent': 'Mozilla/5.0'
          },
          body: mpBody,
          signal: ctrl.signal
        });
        clearTimeout(timer);
        if (res.ok) {
          const text = (await res.text()).trim();
          if (text.startsWith('https://') && !text.includes('<html') && text.length < 220) {
            return { ok: true, url: text, provider: p.name };
          }
        }
      } catch (err) {
        console.warn(`⚠️ [Upload] Proveedor ${p.name} falló:`, err.message);
      }
    }

    return { ok: false, error: 'No se pudo subir la imagen a la nube en este momento.' };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

export function authApiMiddleware() {
  return async (req, res, next) => {
    const url = (req.url || '').split('?')[0];
    const isAuthRoute = url.startsWith('/api/auth/');
    const isStockRoute = url.startsWith('/api/stock/');
    const isStoreRoute = url.startsWith('/api/store/');
    const isUploadRoute = url.startsWith('/api/upload/');
    const isOrdersRoute = url.startsWith('/api/orders/');
    const isDeliveryRoute = url.startsWith('/api/delivery/');
    const isPushRoute = url.startsWith('/api/push/');

    if (!isAuthRoute && !isStockRoute && !isStoreRoute && !isUploadRoute && !isOrdersRoute && !isDeliveryRoute && !isPushRoute) return next();

    res.setHeader('Content-Type', 'application/json; charset=utf-8');

    try {
      // Rutas de estado de tienda
      if (url === '/api/store/status') {
        const open = await isStoreOpen();
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: true, open }));
        return;
      }

      if (url === '/api/store/toggle') {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Método no permitido. Usa POST.' }));
          return;
        }
        const body = await parseJsonBody(req);
        const open = await setStoreOpen(body.open);
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: true, open, message: open ? 'Tienda abierta' : 'Tienda cerrada' }));
        return;
      }

      // Rutas de stock
      if (url === '/api/stock/list') {
        const prods = await getStockList();
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: true, products: prods }));
        return;
      }

      if (url === '/api/stock/verify-and-deduct') {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Método no permitido. Usa POST.' }));
          return;
        }
        const body = await parseJsonBody(req);
        const result = await verifyAndDeductStock(body.items || []);
        res.statusCode = result.ok ? 200 : 400;
        res.end(JSON.stringify(result));
        return;
      }

      if (url === '/api/stock/update') {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Método no permitido. Usa POST.' }));
          return;
        }
        const body = await parseJsonBody(req);
        const result = await updateProductStock(body.id, body.stock, body.activo);
        res.statusCode = 200;
        res.end(JSON.stringify(result));
        return;
      }

      if (url === '/api/stock/save-product') {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Método no permitido. Usa POST.' }));
          return;
        }
        const body = await parseJsonBody(req);
        const result = await saveProduct(body);
        res.statusCode = result.ok ? 200 : 400;
        res.end(JSON.stringify(result));
        return;
      }

      if (url === '/api/stock/delete-product') {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Método no permitido. Usa POST.' }));
          return;
        }
        const body = await parseJsonBody(req);
        const result = await deleteProduct(body.id);
        res.statusCode = result.ok ? 200 : 400;
        res.end(JSON.stringify(result));
        return;
      }

      if (url === '/api/store/settings') {
        if (req.method === 'POST') {
          const body = await parseJsonBody(req);
          const result = await saveStoreSettings(body);
          res.statusCode = result.ok ? 200 : 400;
          res.end(JSON.stringify(result));
          return;
        }
        const settings = await getStoreSettings();
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: true, settings }));
        return;
      }

      if (url === '/api/store/toppings') {
        if (req.method === 'POST') {
          const body = await parseJsonBody(req);
          const result = await saveToppingsConfig(body);
          res.statusCode = result.ok ? 200 : 400;
          res.end(JSON.stringify(result));
          return;
        }
        const data = await getToppingsConfig();
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: true, data }));
        return;
      }

      if (url === '/api/upload/proof') {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Método no permitido. Usa POST.' }));
          return;
        }
        const body = await parseJsonBody(req);
        const result = await handleUploadProof(body);
        res.statusCode = result.ok ? 200 : 502;
        res.end(JSON.stringify(result));
        return;
      }

      // Rutas de pedidos (PostgreSQL: pedidos + detalle_pedidos)
      if (url === '/api/orders/list') {
        const result = await getOrdersList();
        res.statusCode = result.ok ? 200 : 500;
        res.end(JSON.stringify(result));
        return;
      }

      if (url === '/api/orders/create') {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Método no permitido. Usa POST.' }));
          return;
        }
        const body = await parseJsonBody(req);
        const result = await createOrder(body);
        res.statusCode = result.ok ? 200 : 400;
        res.end(JSON.stringify(result));
        return;
      }

      if (url === '/api/orders/update-status') {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Método no permitido. Usa POST.' }));
          return;
        }
        const body = await parseJsonBody(req);
        const result = await updateOrderStatus(body.id, body.status);
        res.statusCode = result.ok ? 200 : 400;
        res.end(JSON.stringify(result));
        return;
      }

      // Rutas Web Push + VAPID
      if (url === '/api/push/public-key') {
        const publicKey = await getVapidPublicKey();
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: true, publicKey }));
        return;
      }

      if (url === '/api/push/subscribe') {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Método no permitido. Usa POST.' }));
          return;
        }
        const body = await parseJsonBody(req);
        const result = await savePushSubscription({
          subscription: body.subscription,
          usuarioId: body.usuarioId || null,
          repartidorId: body.repartidorId || null,
          rol: body.rol || 'cliente',
          userAgent: req.headers['user-agent'] || ''
        });
        res.statusCode = result.ok ? 200 : 400;
        res.end(JSON.stringify(result));
        return;
      }

      if (url === '/api/push/unsubscribe') {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Método no permitido. Usa POST.' }));
          return;
        }
        const body = await parseJsonBody(req);
        const result = await removePushSubscription(body.endpoint);
        res.statusCode = result.ok ? 200 : 400;
        res.end(JSON.stringify(result));
        return;
      }

      if (url === '/api/push/test') {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Método no permitido. Usa POST.' }));
          return;
        }
        const body = await parseJsonBody(req);
        const result = await sendPushTest(body.endpoint, body.title, body.body, body.url);
        res.statusCode = result.ok ? 200 : 400;
        res.end(JSON.stringify(result));
        return;
      }

      // Rutas de Repartidores / Delivery
      if (url === '/api/delivery/list') {
        const result = await listDrivers();
        res.statusCode = result.ok ? 200 : 500;
        res.end(JSON.stringify(result));
        return;
      }

      if (url === '/api/delivery/orders') {
        const parsedUrl = new URL(req.url, 'http://localhost');
        const repId = parsedUrl.searchParams.get('repartidorId') || '';
        const result = await getDriverOrders(repId);
        res.statusCode = result.ok ? 200 : 400;
        res.end(JSON.stringify(result));
        return;
      }

      if (url === '/api/delivery/create') {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Método no permitido. Usa POST.' }));
          return;
        }
        const body = await parseJsonBody(req);
        const result = await createDriver(body);
        res.statusCode = result.ok ? 200 : 400;
        res.end(JSON.stringify(result));
        return;
      }

      if (url === '/api/delivery/update') {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Método no permitido. Usa POST.' }));
          return;
        }
        const body = await parseJsonBody(req);
        const result = await updateDriver(body);
        res.statusCode = result.ok ? 200 : 400;
        res.end(JSON.stringify(result));
        return;
      }

      if (url === '/api/delivery/delete') {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Método no permitido. Usa POST.' }));
          return;
        }
        const body = await parseJsonBody(req);
        const result = await deleteDriver(body.id);
        res.statusCode = result.ok ? 200 : 400;
        res.end(JSON.stringify(result));
        return;
      }

      if (url === '/api/delivery/availability') {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Método no permitido. Usa POST.' }));
          return;
        }
        const body = await parseJsonBody(req);
        const result = await setDriverAvailability(body.repartidorId, body.estado);
        res.statusCode = result.ok ? 200 : 400;
        res.end(JSON.stringify(result));
        return;
      }

      if (url === '/api/delivery/assign') {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Método no permitido. Usa POST.' }));
          return;
        }
        const body = await parseJsonBody(req);
        const result = await assignOrderToDriver(body.codigoPedido, body.repartidorId);
        res.statusCode = result.ok ? 200 : 400;
        res.end(JSON.stringify(result));
        return;
      }

      if (url === '/api/delivery/order-status') {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Método no permitido. Usa POST.' }));
          return;
        }
        const body = await parseJsonBody(req);
        const result = await updateDriverOrderStatus(body.repartidorId, body.codigoPedido, body.status);
        res.statusCode = result.ok ? 200 : 400;
        res.end(JSON.stringify(result));
        return;
      }

      if (url === '/api/stock/donas-unitarias') {
        const stock = await getDonasUnitariasStock();
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: true, stock }));
        return;
      }

      if (url === '/api/stock/update-donas-unitarias') {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Método no permitido. Usa POST.' }));
          return;
        }
        const body = await parseJsonBody(req);
        const result = await setDonasUnitariasStock(body.stock);
        res.statusCode = 200;
        res.end(JSON.stringify(result));
        return;
      }

      // Rutas de autenticación
      if (req.method !== 'POST') {
        res.statusCode = 405;
        res.end(JSON.stringify({ ok: false, error: 'Método no permitido. Usa POST.' }));
        return;
      }

      const body = await parseJsonBody(req);
      let result;

      if (url === '/api/auth/register') {
        result = await handleRegister(body);
      } else if (url === '/api/auth/verify-otp') {
        result = await handleVerifyOtp(body);
      } else if (url === '/api/auth/resend-otp') {
        result = await handleResendOtp(body);
      } else if (url === '/api/auth/login') {
        result = await handleLogin(body);
      } else if (url === '/api/auth/forgot-password') {
        result = await handleForgotPassword(body);
      } else if (url === '/api/auth/verify-reset-otp') {
        result = await handleVerifyResetOtp(body);
      } else if (url === '/api/auth/reset-password') {
        result = await handleResetPassword(body);
      } else if (url === '/api/auth/change-password') {
        result = await handleChangePassword(body);
      } else if (url === '/api/auth/delete-account') {
        result = await handleDeleteAccount(body);
      } else if (url === '/api/auth/cooldown-status') {
        result = await handleGetPasswordCooldown(body);
      } else {
        result = { status: 404, data: { ok: false, error: 'Ruta de autenticación no encontrada.' } };
      }

      res.statusCode = result.status;
      res.end(JSON.stringify(result.data));
    } catch (err) {
      console.error('❌ [Auth/Stock API Error]:', err);
      res.statusCode = 500;
      res.end(JSON.stringify({ ok: false, error: 'Error interno del servidor al procesar la solicitud.' }));
    }
  };
}
