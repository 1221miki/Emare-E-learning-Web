/**
 * certificateService.js
 *
 * ONE fixed, premium certificate design used for ALL courses and ALL students.
 *
 * Fixed (never changes):
 *   - Layout, colors, borders, typography, logo text, seal, footer structure
 *
 * Dynamic per certificate:
 *   - studentName, courseName, certificateId, issueDate, completionDate,
 *     issuerName, QR code / verification URL
 *
 * PDF spec: A4 landscape, print-ready, ~297×210 mm at 72 dpi = 841×595 pt
 */

const PDFDocument = require('pdfkit');
const fs          = require('fs');
const os          = require('os');
const path        = require('path');
const qrcode      = require('qrcode');
const CertificateCounter = require('../models/CertificateCounter');

const DEFAULT_PUBLIC_FRONTEND_URL = 'https://asamnew-emare-elearning.vercel.app';

/**
 * Pick the machine's best reachable LAN IPv4 address for local dev QR codes
 * so phones on the same Wi-Fi/network can open verification URLs instead of
 * failing on `localhost` / `127.0.0.1`.
 */
function getLanIp() {
    const nets = os.networkInterfaces();
    const candidates = [];

    for (const [ifaceName, addrs] of Object.entries(nets)) {
        for (const net of addrs || []) {
            const isV4 = net.family === 'IPv4' || net.family === 4;
            if (!isV4 || net.internal) continue;
            if (net.address.startsWith('169.254.')) continue; // link-local

            const lower = ifaceName.toLowerCase();
            const isVirtual = /vethernet|hyper-v|wsl|docker|vmware|virtualbox|vbox|loopback|tailscale|zerotier/.test(lower);
            const isWifiOrEth = /^(wi-?fi|wlan|ethernet|en\d|eth\d)/.test(lower);
            const isHotspot = net.address.startsWith('192.168.137.');

            let score = 0;
            if (isWifiOrEth) score += 100;
            if (!isVirtual) score += 50;
            if (!isHotspot) score += 20;
            if (net.address.startsWith('192.168.') || net.address.startsWith('10.')) score += 10;

            candidates.push({ address: net.address, score });
        }
    }

    candidates.sort((a, b) => b.score - a.score);
    return candidates[0]?.address || null;
}

function isLocalhostUrl(rawUrl) {
    if (!rawUrl) return false;
    try {
        const parsed = new URL(rawUrl);
        return ['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]'].includes(parsed.hostname.toLowerCase());
    } catch {
        return /\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:|\/|$)/i.test(rawUrl);
    }
}

function replaceLocalhostWithLan(rawUrl) {
    if (!rawUrl || !isLocalhostUrl(rawUrl)) return rawUrl;
    const lanIp = getLanIp();
    if (!lanIp) return rawUrl;
    try {
        const parsed = new URL(rawUrl);
        parsed.hostname = lanIp;
        return parsed.toString().replace(/\/+$/, '');
    } catch {
        return rawUrl.replace(/(localhost|127\.0\.0\.1|0\.0\.0\.0)/i, lanIp).replace(/\/+$/, '');
    }
}

function extractRequestOrigin(req) {
    if (!req) return '';
    const origin = (req.get('origin') || '').trim();
    if (origin && /^https?:\/\//i.test(origin)) {
        return origin.replace(/\/+$/, '');
    }
    const referer = (req.get('referer') || '').trim();
    if (referer && /^https?:\/\//i.test(referer)) {
        try {
            return new URL(referer).origin.replace(/\/+$/, '');
        } catch { /* ignore invalid referer */ }
    }
    return '';
}

/**
 * Resolve the frontend base URL embedded in certificate QR codes.
 *
 * Priority:
 *  1. Non-localhost browser Origin/Referer (e.g. Vercel, custom domain, or LAN IP)
 *  2. Non-localhost PUBLIC_FRONTEND_URL / FRONTEND_URL env var
 *  3. Localhost Origin/Referer or FRONTEND_URL rewritten to the machine's LAN IP
 *  4. Request host (rewritten to LAN IP if localhost) or production Vercel fallback
 */
function resolveVerificationBaseUrl(req) {
    const reqOrigin = extractRequestOrigin(req);
    const envFrontend = (process.env.PUBLIC_FRONTEND_URL || process.env.FRONTEND_URL || '').trim().replace(/\/+$/, '');
    const envAppBase = (process.env.APP_BASE_URL || '').trim().replace(/\/+$/, '');

    if (reqOrigin && !isLocalhostUrl(reqOrigin)) {
        return reqOrigin;
    }
    if (envFrontend && !isLocalhostUrl(envFrontend)) {
        return envFrontend;
    }
    if (reqOrigin) {
        return replaceLocalhostWithLan(reqOrigin);
    }
    if (envFrontend) {
        return replaceLocalhostWithLan(envFrontend);
    }
    if (envAppBase && !isLocalhostUrl(envAppBase)) {
        return envAppBase;
    }
    if (req && req.get && req.get('host')) {
        return replaceLocalhostWithLan(`${req.protocol}://${req.get('host')}`);
    }
    return DEFAULT_PUBLIC_FRONTEND_URL;
}

// ── Palette (fixed for every certificate) ────────────────────────────────────
const C = {
    navy:       '#0d1b4b',   // deep navy  — primary brand dark
    blue:       '#1e3a8a',   // royal blue — header / accent
    gold:       '#c9a84c',   // warm gold  — outer border, lines, seals
    goldLight:  '#e8c97a',   // light gold — inner border, ornaments
    teal:       '#0f766e',   // teal       — course name accent
    white:      '#ffffff',
    offWhite:   '#fafaf7',   // warm off-white background
    darkText:   '#111827',
    midText:    '#374151',
    mutedText:  '#6b7280',
    lightLine:  '#d1d5db',
};

// ── Atomic sequential ID ──────────────────────────────────────────────────────

/**
 * generateCertificateId()
 * Atomically increments a per-year counter in MongoDB.
 * Format: EMARE-CERT-2026-000001
 */
async function generateCertificateId() {
    const year = new Date().getFullYear();
    const key  = `EMARE-CERT-${year}`;
    const counter = await CertificateCounter.findOneAndUpdate(
        { key },
        { $inc: { seq: 1 } },
        { upsert: true, new: true }
    );
    const padded = String(counter.seq).padStart(6, '0');
    return `EMARE-CERT-${year}-${padded}`;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Draw a rounded rectangle path */
function roundedRect(doc, x, y, w, h, r) {
    doc.moveTo(x + r, y)
       .lineTo(x + w - r, y)
       .quadraticCurveTo(x + w, y, x + w, y + r)
       .lineTo(x + w, y + h - r)
       .quadraticCurveTo(x + w, y + h, x + w - r, y + h)
       .lineTo(x + r, y + h)
       .quadraticCurveTo(x, y + h, x, y + h - r)
       .lineTo(x, y + r)
       .quadraticCurveTo(x, y, x + r, y)
       .closePath();
}

/** Draw a centred horizontal line */
function hLine(doc, y, x1, x2, color, width) {
    doc.save()
       .moveTo(x1, y).lineTo(x2, y)
       .lineWidth(width).strokeColor(color).stroke()
       .restore();
}

/** Draw a small diamond ornament */
function diamond(doc, cx, cy, size, color) {
    doc.save()
       .moveTo(cx, cy - size)
       .lineTo(cx + size, cy)
       .lineTo(cx, cy + size)
       .lineTo(cx - size, cy)
       .closePath()
       .fillColor(color).fill()
       .restore();
}

/**
 * Return QR code as a PNG Buffer.
 *
 * Settings chosen for reliable phone-camera decoding:
 *   - width  : 300 px — large enough for any phone camera at arm's length
 *   - margin : 2     — quiet zone required by QR spec for decoders
 *   - errorCorrectionLevel: 'M' — 15 % redundancy, good balance of size vs safety
 *   - color  : black on white — maximum contrast; coloured QRs fail more often
 *   - type   : 'png' + toBuffer() — avoids base64 round-trip, keeps PNG intact
 */
async function qrBuffer(url) {
    return qrcode.toBuffer(url, {
        width: 300,
        margin: 2,
        type: 'png',
        errorCorrectionLevel: 'M',
        color: { dark: '#000000', light: '#ffffff' }
    });
}

// ── Main PDF generator ────────────────────────────────────────────────────────

/**
 * generateCertificatePdf(opts)
 *
 * @param {string} opts.studentName
 * @param {string} opts.courseName
 * @param {string} opts.issuerName       — e.g. "Emare ICT Hub"
 * @param {Date}   opts.issueDate
 * @param {string} opts.certificateId    — ALWAYS from DB record
 * @param {Date}   [opts.completionDate]
 * @param {string} [opts.signerTitle]    — signer's job title
 * @param {string} [opts.verificationBaseUrl] — backend base URL (from the issuing
 *        request: req.protocol + req.get('host')). The QR always points at THIS
 *        backend's self-contained /api/certificates/verify-page/:id route, so the
 *        URL always resolves and queries the SAME database that issued the
 *        certificate. Falls back to APP_BASE_URL / localhost when absent.
 * @returns {Promise<{ filePath, filename, verifyUrl }>}
 */
async function generateCertificatePdf({
    studentName,
    courseName,
    issuerName   = 'Emare ICT Hub',
    issueDate,
    certificateId,
    completionDate,
    signerTitle  = 'Chief Learning Officer',
    verificationBaseUrl
}) {
    // ── Output path ───────────────────────────────────────────────────────────
    const certsDir = path.join(__dirname, '..', 'public', 'certificates');
    if (!fs.existsSync(certsDir)) fs.mkdirSync(certsDir, { recursive: true });
    const filename = `${certificateId}.pdf`;
    const filePath = path.join(certsDir, filename);

    // ── Verification URL (QR code target) ────────────────────────────────────
    // Points to the React frontend /verify-certificate/:id route.
    // Uses verificationBaseUrl when passed by the request controller, and never
    // leaves `localhost`/`127.0.0.1` in the QR code so mobile phones can scan it.
    const rawBase = (verificationBaseUrl || resolveVerificationBaseUrl(null) || DEFAULT_PUBLIC_FRONTEND_URL)
        .trim()
        .replace(/\/+$/, '');
    const frontendBase = replaceLocalhostWithLan(rawBase);
    const verifyUrl = `${frontendBase}/verify-certificate/${encodeURIComponent(certificateId)}`;

    // ── Date strings ──────────────────────────────────────────────────────────
    const issueDateStr = new Date(issueDate || Date.now()).toLocaleDateString('en-US', {
        year: 'numeric', month: 'long', day: 'numeric'
    });
    const completionDateStr = completionDate
        ? new Date(completionDate).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
        : issueDateStr;

    return new Promise(async (resolve, reject) => {
        try {
            // ── Document setup ────────────────────────────────────────────────
            const doc = new PDFDocument({
                size:    'A4',
                layout:  'landscape',
                margin:  0,
                info: {
                    Title:    `Certificate of Completion — ${courseName}`,
                    Author:   'Emare ICT Hub',
                    Subject:  `Certificate for ${studentName}`,
                    Keywords: `certificate completion ${certificateId}`
                }
            });

            const stream = fs.createWriteStream(filePath);
            doc.pipe(stream);

            const W = doc.page.width;   // 841.89 pt
            const H = doc.page.height;  // 595.28 pt

            // ════════════════════════════════════════════════════════════════
            // LAYER 1 — Solid cream background
            // ════════════════════════════════════════════════════════════════
            doc.rect(0, 0, W, H).fill(C.offWhite);

            // ════════════════════════════════════════════════════════════════
            // LAYER 2 — Navy left + right side panels (decorative)
            // ════════════════════════════════════════════════════════════════
            doc.rect(0, 0, 58, H).fill(C.navy);
            doc.rect(W - 58, 0, 58, H).fill(C.navy);

            // Gold vertical accent lines on panels
            doc.save()
               .moveTo(54, 0).lineTo(54, H).lineWidth(2).strokeColor(C.gold).stroke()
               .restore();
            doc.save()
               .moveTo(W - 54, 0).lineTo(W - 54, H).lineWidth(2).strokeColor(C.gold).stroke()
               .restore();

            // Small gold diamond ornaments on panels
            for (let yy = 60; yy < H - 40; yy += 70) {
                diamond(doc, 29, yy, 5, C.goldLight);
                diamond(doc, W - 29, yy, 5, C.goldLight);
            }

            // ════════════════════════════════════════════════════════════════
            // LAYER 3 — Double gold outer border (inside the panels)
            // ════════════════════════════════════════════════════════════════
            doc.save();
            roundedRect(doc, 66, 16, W - 132, H - 32, 8);
            doc.lineWidth(3).strokeColor(C.gold).stroke();
            doc.restore();

            doc.save();
            roundedRect(doc, 72, 22, W - 144, H - 44, 5);
            doc.lineWidth(1).strokeColor(C.goldLight).stroke();
            doc.restore();

            // ════════════════════════════════════════════════════════════════
            // LAYER 4 — Navy header band
            // ════════════════════════════════════════════════════════════════
            const HEADER_H = 88;
            doc.save();
            doc.rect(66, 16, W - 132, HEADER_H).fill(C.navy);
            doc.restore();

            // Gold bottom edge of header band
            hLine(doc, 16 + HEADER_H, 66, W - 66, C.gold, 2.5);

            // ── Platform name (top-left inside header) ────────────────────
            doc.save()
               .font('Helvetica-Bold')
               .fontSize(9)
               .fillColor(C.goldLight)
               .text('EMARE ICT HUB', 86, 30, {
                   characterSpacing: 3,
                   width: 180
               })
               .restore();

            // ── Thin gold underline below platform name ───────────────────
            hLine(doc, 46, 86, 230, C.gold, 0.75);

            // ── Sub-label ─────────────────────────────────────────────────
            doc.save()
               .font('Helvetica')
               .fontSize(7.5)
               .fillColor('#94a3b8')
               .text('ETHIOPIAN TECH LEARNING PLATFORM', 86, 50, {
                   characterSpacing: 1.5, width: 240
               })
               .restore();

            // ── Big certificate title (centred in header) ─────────────────
            doc.save()
               .font('Helvetica-Bold')
               .fontSize(30)
               .fillColor(C.white)
               .text('CERTIFICATE OF COMPLETION', 0, 32, {
                   align: 'center',
                   width: W,
                   characterSpacing: 2
               })
               .restore();

            // ── Thin gold ornament lines flanking the title ───────────────
            hLine(doc, 75, 86, W / 2 - 210, C.gold, 0.75);
            hLine(doc, 75, W / 2 + 210, W - 86, C.gold, 0.75);
            diamond(doc, W / 2, 75, 4.5, C.gold);

            // ════════════════════════════════════════════════════════════════
            // LAYER 5 — Gold seal / badge (top-right corner of header)
            // ════════════════════════════════════════════════════════════════
            const SX = W - 86 - 52;  // right-side position
            const SY = 26;
            const SR = 34;

            // Outer gear-like ring
            doc.save().circle(SX, SY + SR, SR + 6).lineWidth(2).strokeColor(C.gold).stroke().restore();
            doc.save().circle(SX, SY + SR, SR + 2).lineWidth(1).strokeColor(C.goldLight).stroke().restore();

            // Filled circle
            doc.save().circle(SX, SY + SR, SR).fillColor(C.navy).fill().restore();

            // Inner ring
            doc.save().circle(SX, SY + SR, SR - 5).lineWidth(0.8).strokeColor(C.goldLight).stroke().restore();

            // Seal text
            doc.save()
               .font('Helvetica-Bold')
               .fontSize(5.5)
               .fillColor(C.gold)
               .text('★  CERTIFIED  ★', SX - 26, SY + SR - 14, { width: 52, align: 'center', characterSpacing: 0.5 })
               .font('Helvetica-Bold')
               .fontSize(10)
               .fillColor(C.white)
               .text('EMARE', SX - 26, SY + SR - 5, { width: 52, align: 'center' })
               .font('Helvetica')
               .fontSize(5)
               .fillColor(C.goldLight)
               .text('ICT HUB', SX - 26, SY + SR + 7, { width: 52, align: 'center', characterSpacing: 1 })
               .restore();

            // ════════════════════════════════════════════════════════════════
            // LAYER 6 — Body content
            // ════════════════════════════════════════════════════════════════
            let bodyY = 16 + HEADER_H + 26;

            // ── "This certificate is proudly presented to" ────────────────
            doc.save()
               .font('Helvetica')
               .fontSize(12)
               .fillColor(C.midText)
               .text('This certificate is proudly presented to', 0, bodyY, {
                   align: 'center', width: W
               })
               .restore();

            bodyY += 22;

            // ── Student name ──────────────────────────────────────────────
            // Dynamic value — large, bold, with gold underline
            const sName = (studentName || 'Student Name').toUpperCase();
            doc.save()
               .font('Helvetica-Bold')
               .fontSize(34)
               .fillColor(C.navy)
               .text(sName, 80, bodyY, {
                   align: 'center', width: W - 160
               })
               .restore();

            bodyY += 46;

            // Gold underline beneath student name
            const nameWidth = Math.min((sName.length * 18), 420);
            const nameX     = (W - nameWidth) / 2;
            hLine(doc, bodyY, nameX, nameX + nameWidth, C.gold, 1.5);
            diamond(doc, nameX, bodyY, 4, C.gold);
            diamond(doc, nameX + nameWidth, bodyY, 4, C.gold);

            bodyY += 18;

            // ── "for successfully completing" ─────────────────────────────
            doc.save()
               .font('Helvetica')
               .fontSize(12)
               .fillColor(C.midText)
               .text('for successfully completing', 0, bodyY, {
                   align: 'center', width: W
               })
               .restore();

            bodyY += 20;

            // ── Course name (teal, prominent) ─────────────────────────────
            doc.save()
               .font('Helvetica-Bold')
               .fontSize(19)
               .fillColor(C.teal)
               .text(courseName || 'Course Title', 80, bodyY, {
                   align: 'center', width: W - 160
               })
               .restore();

            bodyY += 32;

            // ── "and has demonstrated the required skills..." ─────────────
            doc.save()
               .font('Helvetica-Oblique')
               .fontSize(10)
               .fillColor(C.mutedText)
               .text(
                   'and has demonstrated the knowledge, skills, and dedication required to earn this credential.',
                   80, bodyY,
                   { align: 'center', width: W - 160 }
               )
               .restore();

            bodyY += 28;

            // ════════════════════════════════════════════════════════════════
            // LAYER 7 — Divider with ornaments
            // ════════════════════════════════════════════════════════════════
            hLine(doc, bodyY, 80, W - 80, C.lightLine, 0.75);
            diamond(doc, W / 2, bodyY, 5, C.gold);
            diamond(doc, 80, bodyY, 3.5, C.goldLight);
            diamond(doc, W - 80, bodyY, 3.5, C.goldLight);

            bodyY += 18;

            // ════════════════════════════════════════════════════════════════
            // LAYER 8 — Bottom info row: Signature | Details | QR
            // ════════════════════════════════════════════════════════════════
            const COL_W = (W - 160) / 3;   // width of each of 3 columns
            const COL1  = 86;              // left column x
            const COL2  = COL1 + COL_W + 20;
            const COL3  = COL2 + COL_W + 20;
            const INFO_Y = bodyY;

            // ── Column 1: Signature ───────────────────────────────────────
            // Stylised signature line
            const sigY = INFO_Y + 28;
            doc.save()
               .font('Helvetica-Oblique')
               .fontSize(16)
               .fillColor(C.navy)
               .text(issuerName || 'Emare ICT Hub', COL1, INFO_Y + 4, { width: COL_W })
               .restore();

            hLine(doc, sigY, COL1, COL1 + COL_W, C.navy, 0.8);

            doc.save()
               .font('Helvetica-Bold')
               .fontSize(9)
               .fillColor(C.darkText)
               .text(issuerName || 'Emare ICT Hub', COL1, sigY + 5, { width: COL_W })
               .restore();

            doc.save()
               .font('Helvetica')
               .fontSize(8.5)
               .fillColor(C.mutedText)
               .text(signerTitle, COL1, sigY + 17, { width: COL_W })
               .restore();

            doc.save()
               .font('Helvetica')
               .fontSize(8)
               .fillColor(C.mutedText)
               .text('Emare ICT Hub', COL1, sigY + 28, { width: COL_W })
               .restore();

            // ── Column 2: Certificate details ─────────────────────────────
            const detailLineH = 14;
            const fields = [
                { label: 'CERTIFICATE ID',    value: certificateId },
                { label: 'ISSUE DATE',        value: issueDateStr },
                { label: 'COMPLETION DATE',   value: completionDateStr },
                { label: 'ISSUING AUTHORITY', value: 'Emare ICT Hub' },
            ];

            fields.forEach((f, i) => {
                const fy = INFO_Y + i * detailLineH;
                doc.save()
                   .font('Helvetica-Bold')
                   .fontSize(6.5)
                   .fillColor(C.mutedText)
                   .text(f.label, COL2, fy, { width: COL_W, characterSpacing: 0.5 })
                   .restore();
                doc.save()
                   .font('Helvetica-Bold')
                   .fontSize(9)
                   .fillColor(C.darkText)
                   .text(f.value, COL2, fy + 7, { width: COL_W })
                   .restore();
            });

            // ── Column 3: QR code ─────────────────────────────────────────
            try {
                const qrBuf = await qrBuffer(verifyUrl);
                const QR_SIZE = 90;   // 90 pt ≈ 32 mm — readable by any phone camera
                doc.image(qrBuf, COL3, INFO_Y - 4, { width: QR_SIZE, height: QR_SIZE });

                doc.save()
                   .font('Helvetica-Bold')
                   .fontSize(6.5)
                   .fillColor(C.mutedText)
                   .text('SCAN TO VERIFY', COL3, INFO_Y + QR_SIZE, {
                       width: QR_SIZE, align: 'center', characterSpacing: 0.5
                   })
                   .restore();
            } catch (qrErr) {
                console.warn('[certificateService] QR failed:', qrErr.message);
            }

            // ════════════════════════════════════════════════════════════════
            // LAYER 9 — Navy footer strip
            // ════════════════════════════════════════════════════════════════
            const FOOTER_H = 26;
            const FOOTER_Y = H - 16 - FOOTER_H;

            doc.save().rect(66, FOOTER_Y, W - 132, FOOTER_H).fill(C.navy).restore();
            hLine(doc, FOOTER_Y, 66, W - 66, C.gold, 1.5);

            doc.save()
               .font('Helvetica')
               .fontSize(7.5)
               .fillColor('#94a3b8')
               .text(
                   `Verify this certificate online at: ${verifyUrl}   |   Certificate ID: ${certificateId}   |   © ${new Date().getFullYear()} Emare ICT Hub`,
                   78,
                   FOOTER_Y + 8,
                   { width: W - 156, align: 'center' }
               )
               .restore();

            // ── Finish ────────────────────────────────────────────────────
            doc.end();
            stream.on('finish', () => resolve({ filePath, filename, verifyUrl }));
            stream.on('error', reject);

        } catch (err) {
            reject(err);
        }
    });
}

module.exports = {
    generateCertificatePdf,
    generateCertificateId,
    resolveVerificationBaseUrl,
    replaceLocalhostWithLan,
    getLanIp
};
