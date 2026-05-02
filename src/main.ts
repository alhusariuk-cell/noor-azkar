/**
 * Noor Azkar v2.1.6 — Morning & Evening Adhkar, General Zikr, Free Tasbih
 * for Even Realities G2 Smart Glasses
 *
 * Modes:
 *   MENU      – top-level section selector (4 options)
 *   DHIKR     – display current adhkar with tap counter + auto-advance
 *   ZIKR_SEL  – General Zikr selector (list of common adhkar)
 *   ZIKR      – single zikr with large visible counter
 *   TASBIH    – free counter, tap to count, swipe right to reset
 *   COMPLETE  – session complete screen, auto-exit after 3s
 *
 * Gestures:
 *   MENU:     swipe = scroll items, tap = enter, 2x = exit
 *   DHIKR:    tap = count/advance, swipe left = skip, swipe right = back, 2x = menu
 *   ZIKR_SEL: swipe = scroll, tap = select, 2x = menu
 *   ZIKR:     tap = count, swipe right = reset, 2x = zikr_sel
 *   TASBIH:   tap = count, swipe right = reset, 2x = menu
 */
import {
  waitForEvenAppBridge,
  CreateStartUpPageContainer,
  TextContainerProperty,
  ImageContainerProperty,
  ImageRawDataUpdate,
  OsEventTypeList,
} from '@evenrealities/even_hub_sdk'
import { MORNING_AZKAR, EVENING_AZKAR } from './azkar-data'
import type { Dhikr } from './azkar-data'

// G2 display constants
const DISPLAY_W    = 576
const DISPLAY_H    = 288
const IMG_W        = 400
const IMG_H        = 200
const QUAD_W       = 200
const QUAD_H       = 100
const IMG_OFFSET_X = (DISPLAY_W - IMG_W) / 2
const IMG_OFFSET_Y = (DISPLAY_H - IMG_H) / 2

// Layout — same as Noor Quran
const TEXT_AREA_H = 174
const FOOTER_H    = IMG_H - TEXT_AREA_H   // 26 px
const TEXT_COL_W  = 380
const COL_LEFT    = (IMG_W - TEXT_COL_W) / 2   // 10
const COL_RIGHT   = COL_LEFT + TEXT_COL_W       // 390

// Typography — UthmanicHafs (same as Noor Quran)
const ARABIC_FONT_URL    = '/fonts/UthmanicHafs.woff2'
const ARABIC_FONT_FAMILY = 'UthmanicHafs'
const DHIKR_FONT_SIZE    = 20
const UI_FONT_SIZE       = 11

// General Zikr list — clean text (no tashkeel), full text (no truncation)
interface ZikrItem { text: string; defaultCount: number }
const GENERAL_ZIKR: ZikrItem[] = [
  { text: 'لا اله الا الله', defaultCount: 100 },
  { text: 'اللهم صل على سيدنا محمد', defaultCount: 100 },
  { text: 'لا حول ولا قوة الا بالله', defaultCount: 100 },
  { text: 'سبحان الله', defaultCount: 33 },
  { text: 'الحمد لله', defaultCount: 33 },
  { text: 'الله اكبر', defaultCount: 34 },
  { text: 'سبحان الله وبحمده', defaultCount: 100 },
  { text: 'سبحان الله العظيم', defaultCount: 100 },
  { text: 'استغفر الله', defaultCount: 100 },
  { text: 'حسبنا الله ونعم الوكيل', defaultCount: 100 },
  { text: 'سبحان الله وبحمده سبحان الله العظيم', defaultCount: 100 },
]

// State
type AppMode = 'menu' | 'dhikr' | 'zikr_sel' | 'zikr' | 'tasbih' | 'complete'
let _bridge: any = null
let mode: AppMode = 'menu'
let menuIndex  = 0
let session: 'morning' | 'evening' = 'morning'
let azkarList: Dhikr[] = MORNING_AZKAR
let dhikrIndex = 0
let tapCount   = 0
let zikrSelIndex = 0
let zikrTapCount = 0
let tasbihCount  = 0
let fontLoaded   = false
let lastEventTime  = 0
let lastSwipeTime  = 0
const EVENT_DEBOUNCE_MS = 350
const SWIPE_DEBOUNCE_MS = 400

// Reset confirmation state
let resetPending = false
let resetPendingTimer: ReturnType<typeof setTimeout> | null = null
const RESET_CONFIRM_MS = 3000

// Render queue
let renderQueue: (() => Promise<void>)[] = []
let renderRunning  = false
let renderGeneration = 0
function enqueueRender(fn: () => Promise<void>): void {
  renderGeneration++
  renderQueue = [fn]
  if (!renderRunning) drainQueue()
}
async function drainQueue(): Promise<void> {
  renderRunning = true
  while (renderQueue.length > 0) {
    const next = renderQueue.shift()!
    try { await next() } catch (e) { console.error('[Azkar] Queue error:', e) }
  }
  renderRunning = false
}

async function getBridge(): Promise<any> {
  if (!_bridge) _bridge = await waitForEvenAppBridge()
  return _bridge
}
const delay = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

async function ensureFontLoaded(): Promise<void> {
  if (fontLoaded) return
  try {
    const font = new FontFace(ARABIC_FONT_FAMILY, `url(${ARABIC_FONT_URL})`)
    document.fonts.add(await font.load())
  } catch (e) {
    console.warn('[Azkar] Font load failed:', e)
  }
  fontLoaded = true
}

// Strip Uthmanic orthographic marks that render as filled circles on UthmanicHafs canvas
// Uses the same narrow range as Noor Quran — tashkeel is preserved
function stripMarkers(text: string): string {
  return text
    // Uthmanic Quranic annotation symbols (same range as Noor Quran stripWaqfMarkers)
    .replace(/[\u06DF-\u06E8\u06EA-\u06ED\u0600-\u0605]/g, '')
    // Arabic ornamental brackets ﴿ ﴾ (U+FD3E, U+FD3F) — render as circles
    .replace(/[\uFD3E\uFD3F]/g, '')
    // Arabic comma U+060C — UthmanicHafs has no glyph for it, renders as circle
    .replace(/\u060C/g, '')
    // Arabic semicolon U+061B and Arabic question mark U+061F — same issue
    .replace(/[\u061B\u061F]/g, '')
    .replace(/\s+/g, ' ').trim()
}

// Canvas helpers
function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas')
  c.width = w; c.height = h
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, w, h)
  return [c, ctx]
}
function canvasToPngBytes(canvas: HTMLCanvasElement): Uint8Array {
  const b64 = canvas.toDataURL('image/png').split(',')[1]
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}
function sliceQuadrants(canvas: HTMLCanvasElement): [Uint8Array, Uint8Array, Uint8Array, Uint8Array] {
  const quad = (sx: number, sy: number): Uint8Array => {
    const [t, tc] = makeCanvas(QUAD_W, QUAD_H)
    tc.drawImage(canvas, sx, sy, QUAD_W, QUAD_H, 0, 0, QUAD_W, QUAD_H)
    return canvasToPngBytes(t)
  }
  return [quad(0, 0), quad(QUAD_W, 0), quad(0, QUAD_H), quad(QUAD_W, QUAD_H)]
}
// Justified Arabic text wrapping (same algorithm as Noor Quran)
function wrapArabicText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  fontSize: number
): string[] {
  ctx.font = `${fontSize}px '${ARABIC_FONT_FAMILY}', serif`
  const paragraphs = text.split('\n')
  const lines: string[] = []
  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean)
    if (words.length === 0) { lines.push(''); continue }
    let current = ''
    for (const word of words) {
      const test = current ? `${current} ${word}` : word
      if (ctx.measureText(test).width <= maxWidth) {
        current = test
      } else {
        if (current) lines.push(current)
        current = word
      }
    }
    if (current) lines.push(current)
  }
  return lines
}

function drawJustifiedLine(
  ctx: CanvasRenderingContext2D,
  lineText: string,
  y: number,
  _isLastLine: boolean,
  fontSize: number
): void {
  // Centred layout — cleaner for dhikr text
  ctx.font = `${fontSize}px '${ARABIC_FONT_FAMILY}', serif`
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'center'
  ctx.direction = 'rtl'
  ctx.fillText(lineText, IMG_W / 2, y)
}

// drawFooter — full-width footer (menu, dhikr, zikr_sel screens)
function drawFooter(
  ctx: CanvasRenderingContext2D,
  leftText: string,
  centreText: string,
  rightText: string
): void {
  ctx.strokeStyle = '#444'; ctx.lineWidth = 1
  ctx.beginPath(); ctx.moveTo(COL_LEFT, TEXT_AREA_H); ctx.lineTo(COL_RIGHT, TEXT_AREA_H); ctx.stroke()
  const fy = TEXT_AREA_H + FOOTER_H / 2
  ctx.textBaseline = 'middle'; ctx.fillStyle = '#888'
  ctx.font = `${UI_FONT_SIZE}px monospace`
  ctx.direction = 'ltr'
  if (leftText)   { ctx.textAlign = 'left';  ctx.fillText(leftText,   COL_LEFT,  fy) }
  if (centreText) { ctx.textAlign = 'center'; ctx.fillText(centreText, IMG_W / 2, fy) }
  if (rightText)  {
    ctx.font = `${UI_FONT_SIZE}px '${ARABIC_FONT_FAMILY}', serif`
    ctx.textAlign = 'right'; ctx.direction = 'rtl'
    ctx.fillText(rightText, COL_RIGHT, fy)
  }
}

// drawHintsLeft — draws hints only into the LEFT half of the bottom row (x 0–200).
// Used on tasbih/zikr screens so the right half stays a clean counter zone.
function drawHintsLeft(
  ctx: CanvasRenderingContext2D,
  line1: string,
  line2: string
): void {
  // Separator spanning full width — drawn 1px inside the canvas so it is never clipped
  const SEP_Y = TEXT_AREA_H - 1
  ctx.strokeStyle = '#444'; ctx.lineWidth = 1
  ctx.beginPath(); ctx.moveTo(COL_LEFT, SEP_Y); ctx.lineTo(COL_RIGHT, SEP_Y); ctx.stroke()
  // Vertical divider between left hint area and right counter area
  ctx.beginPath(); ctx.moveTo(QUAD_W, SEP_Y); ctx.lineTo(QUAD_W, IMG_H); ctx.stroke()
  const fy1 = SEP_Y + 7
  const fy2 = SEP_Y + 18
  ctx.textBaseline = 'top'; ctx.fillStyle = '#888'
  ctx.font = `${UI_FONT_SIZE}px monospace`; ctx.direction = 'ltr'; ctx.textAlign = 'left'
  if (line1) ctx.fillText(line1, COL_LEFT, fy1)
  if (line2) ctx.fillText(line2, COL_LEFT, fy2)
}

// MENU rendering
const MENU_ITEMS = [
  '\u0627\u0644\u0623\u0630\u0643\u0627\u0631 \u0627\u0644\u0635\u0628\u0627\u062d\u064a\u0629',
  '\u0627\u0644\u0623\u0630\u0643\u0627\u0631 \u0627\u0644\u0645\u0633\u0627\u0626\u064a\u0629',
  '\u0627\u0644\u0623\u0630\u0643\u0627\u0631 \u0627\u0644\u0639\u0627\u0645\u0629',
  '\u0639\u062f\u0627\u062f \u0627\u0644\u062a\u0633\u0628\u064a\u062d',
]
function renderMenuQuads(): [Uint8Array, Uint8Array, Uint8Array, Uint8Array] {
  const [canvas, ctx] = makeCanvas(IMG_W, IMG_H)
  const rowH = Math.floor(TEXT_AREA_H / MENU_ITEMS.length)
  MENU_ITEMS.forEach((item, i) => {
    const isActive = i === menuIndex
    const y = i * rowH
    const midY = y + rowH / 2
    if (isActive) {
      ctx.fillStyle = '#1a1500'
      ctx.fillRect(COL_LEFT, y, TEXT_COL_W, rowH)
    }
    ctx.fillStyle = isActive ? '#FFD700' : '#666'
    ctx.font = `${isActive ? DHIKR_FONT_SIZE : DHIKR_FONT_SIZE - 2}px '${ARABIC_FONT_FAMILY}', serif`
    ctx.textAlign = 'right'; ctx.direction = 'rtl'; ctx.textBaseline = 'middle'
    ctx.fillText(item, COL_RIGHT - 4, midY)
  })
  drawFooter(ctx, '', 'swipe: scroll   tap: select', '')
  return sliceQuadrants(canvas)
}

// DHIKR rendering
function renderDhikrQuads(): [Uint8Array, Uint8Array, Uint8Array, Uint8Array] {
  const [canvas, ctx] = makeCanvas(IMG_W, IMG_H)
  const dhikr = azkarList[dhikrIndex]
  if (!dhikr) return sliceQuadrants(canvas)

  // Auto-fit font size (strip markers before rendering)
  const cleanText = stripMarkers(dhikr.text)
  let fontSize = DHIKR_FONT_SIZE
  let lines: string[] = []
  for (let fs = DHIKR_FONT_SIZE; fs >= 11; fs--) {
    lines = wrapArabicText(ctx, cleanText, TEXT_COL_W, fs)
    if (lines.length * (fs + 6) <= TEXT_AREA_H) { fontSize = fs; break }
  }
  const lineH   = Math.min(Math.floor(TEXT_AREA_H / Math.max(lines.length, 1)), fontSize + 10)
  const totalTH = lineH * lines.length
  const startY  = (TEXT_AREA_H - totalTH) / 2

  ctx.fillStyle = '#fff'
  lines.forEach((line, i) => {
    const y = startY + i * lineH + lineH / 2
    const isLast = i === lines.length - 1
    drawJustifiedLine(ctx, line, y, isLast, fontSize)
  })

  const beadStr = `${tapCount}/${dhikr.count}`
  const progStr = `${dhikrIndex + 1}/${azkarList.length}`
  drawFooter(ctx, beadStr, progStr, '')
  return sliceQuadrants(canvas)
}

// ZIKR_SEL rendering
const ZIKR_VISIBLE = 5
function renderZikrSelQuads(): [Uint8Array, Uint8Array, Uint8Array, Uint8Array] {
  const [canvas, ctx] = makeCanvas(IMG_W, IMG_H)
  const rowH  = Math.floor(TEXT_AREA_H / ZIKR_VISIBLE)
  const half  = Math.floor(ZIKR_VISIBLE / 2)
  const start = Math.max(0, Math.min(zikrSelIndex - half, GENERAL_ZIKR.length - ZIKR_VISIBLE))
  const visible = GENERAL_ZIKR.slice(start, start + ZIKR_VISIBLE)
  visible.forEach((item, i) => {
    const isActive = start + i === zikrSelIndex
    const y = i * rowH; const midY = y + rowH / 2
    if (isActive) { ctx.fillStyle = '#1a1500'; ctx.fillRect(COL_LEFT, y, TEXT_COL_W, rowH) }
    // Show full text — no truncation
    ctx.fillStyle = isActive ? '#FFD700' : '#888'
    ctx.font = `${isActive ? DHIKR_FONT_SIZE - 1 : DHIKR_FONT_SIZE - 3}px '${ARABIC_FONT_FAMILY}', serif`
    ctx.textAlign = 'right'; ctx.direction = 'rtl'; ctx.textBaseline = 'middle'
    ctx.fillText(item.text, COL_RIGHT - 4, midY)
    // Count target on left side
    ctx.fillStyle = isActive ? '#FFD700' : '#555'
    ctx.font = `${UI_FONT_SIZE}px monospace`
    ctx.textAlign = 'left'; ctx.direction = 'ltr'
    ctx.fillText('\u00d7' + String(item.defaultCount), COL_LEFT + 2, midY)
  })
  drawFooter(ctx, '', 'swipe: scroll   tap: select', '')
  return sliceQuadrants(canvas)
}

// ZIKR rendering (large counter)
function renderZikrQuads(): [Uint8Array, Uint8Array, Uint8Array, Uint8Array] {
  const [canvas, ctx] = makeCanvas(IMG_W, IMG_H)
  const item = GENERAL_ZIKR[zikrSelIndex]
  if (!item) return sliceQuadrants(canvas)
  // Text zone: top 90px
  const textZoneH = 90
  const lines = wrapArabicText(ctx, item.text, TEXT_COL_W, DHIKR_FONT_SIZE)
  const maxLines = Math.floor(textZoneH / (DHIKR_FONT_SIZE + 6))
  const vis = lines.slice(0, maxLines)
  const lineH = Math.floor(textZoneH / Math.max(vis.length, 1))
  ctx.fillStyle = '#fff'
  vis.forEach((line, i) => {
    drawJustifiedLine(ctx, line, i * lineH + lineH / 2, i === vis.length - 1, DHIKR_FONT_SIZE)
  })
  ctx.strokeStyle = '#333'; ctx.lineWidth = 1
  ctx.beginPath(); ctx.moveTo(COL_LEFT, textZoneH + 2); ctx.lineTo(COL_RIGHT, textZoneH + 2); ctx.stroke()
  drawHintsLeft(ctx, 'tap: count', '↑ swipe: reset')
  return sliceQuadrants(canvas)
}

// Fast counter quad — renders only the bottom-right quad (200×100).
// Pure counter zone: no hint text — hints live in the bottom-left quad (static).
function renderCounterQuad(count: number, total: number): Uint8Array {
  const [canvas, ctx] = makeCanvas(QUAD_W, QUAD_H)
  // Large counter number — centred in the full 100px height
  ctx.fillStyle = '#FFD700'
  ctx.font = 'bold 52px monospace'
  ctx.textAlign = 'center'; ctx.direction = 'ltr'; ctx.textBaseline = 'middle'
  ctx.fillText(String(count), QUAD_W / 2, QUAD_H / 2)
  // Small remaining label below — only for zikr (total > 0)
  if (total > 0) {
    const remaining = total - count
    ctx.fillStyle = '#555'; ctx.font = '11px monospace'
    ctx.fillText(remaining > 0 ? `${remaining} left` : 'done ✓', QUAD_W / 2, QUAD_H / 2 + 32)
  }
  return canvasToPngBytes(canvas)
}

// Reset confirmation quad — shown after first swipe, prompts second swipe to confirm
function renderResetConfirmQuad(): Uint8Array {
  const [canvas, ctx] = makeCanvas(QUAD_W, QUAD_H)
  ctx.fillStyle = '#FF4444'
  ctx.font = 'bold 13px monospace'
  ctx.textAlign = 'center'; ctx.direction = 'ltr'; ctx.textBaseline = 'middle'
  ctx.fillText('swipe up again', QUAD_W / 2, QUAD_H * 0.35)
  ctx.fillText('to reset', QUAD_W / 2, QUAD_H * 0.35 + 18)
  ctx.fillStyle = '#555'; ctx.font = '11px monospace'
  ctx.fillText('(tap to cancel)', QUAD_W / 2, QUAD_H * 0.35 + 38)
  ctx.strokeStyle = '#444'; ctx.lineWidth = 1
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(QUAD_W, 0); ctx.stroke()
  return canvasToPngBytes(canvas)
}

function clearResetPending(): void {
  resetPending = false
  if (resetPendingTimer !== null) { clearTimeout(resetPendingTimer); resetPendingTimer = null }
}
// Fast counter update for tasbih — only bottom-right quad
function renderTasbihCounterQuad(count: number): Uint8Array {
  return renderCounterQuad(count, 0)
}
// Fast counter update for zikr — only bottom-right quad
function renderZikrCounterQuad(count: number): Uint8Array {
  const item = GENERAL_ZIKR[zikrSelIndex]
  const total = item ? item.defaultCount : 0
  return renderCounterQuad(count, total)
}
// Fast counter update for dhikr — only bottom-right quad
function renderDhikrCounterQuad(count: number, total: number): Uint8Array {
  return renderCounterQuad(count, total)
}

// TASBIH rendering
function renderTasbihQuads(): [Uint8Array, Uint8Array, Uint8Array, Uint8Array] {
  const [canvas, ctx] = makeCanvas(IMG_W, IMG_H)
  ctx.fillStyle = '#FFD700'
  ctx.font = `${DHIKR_FONT_SIZE}px '${ARABIC_FONT_FAMILY}', serif`
  ctx.textAlign = 'center'; ctx.direction = 'rtl'; ctx.textBaseline = 'middle'
  ctx.fillText('\u0639\u062f\u0627\u062f \u0627\u0644\u062a\u0633\u0628\u064a\u062d', IMG_W / 2, 80)
  drawHintsLeft(ctx, 'tap: count', '↑ swipe: reset')
  return sliceQuadrants(canvas)
}

// COMPLETE rendering
function renderCompleteQuads(): [Uint8Array, Uint8Array, Uint8Array, Uint8Array] {
  const [canvas, ctx] = makeCanvas(IMG_W, IMG_H)
  ctx.fillStyle = '#FFD700'
  ctx.font = `bold ${DHIKR_FONT_SIZE + 6}px '${ARABIC_FONT_FAMILY}', serif`
  ctx.textAlign = 'center'; ctx.direction = 'rtl'; ctx.textBaseline = 'middle'
  ctx.fillText('\u0623\u062d\u0633\u0646\u062a', IMG_W / 2, 80)
  ctx.fillStyle = '#888'
  ctx.font = `${DHIKR_FONT_SIZE}px '${ARABIC_FONT_FAMILY}', serif`
  ctx.fillText('\u0627\u0643\u062a\u0645\u0644\u062a \u0627\u0644\u0623\u0630\u0643\u0627\u0631', IMG_W / 2, 120)
  return sliceQuadrants(canvas)
}

// SDK helpers
async function sendImage(id: number, name: string, data: Uint8Array): Promise<void> {
  const bridge = await getBridge()
  await Promise.race([
    bridge.updateImageRawData(new ImageRawDataUpdate({ containerID: id, containerName: name, imageData: data })),
    new Promise<void>(r => setTimeout(r, 400)),
  ])
}
async function sendQuads(tiles: [Uint8Array, Uint8Array, Uint8Array, Uint8Array]): Promise<void> {
  const [tl, tr, bl, br] = tiles
  // Sequential sends — parallel BLE calls crash iOS WKWebView
  await sendImage(1, 'quad_tl', tl)
  await sendImage(2, 'quad_tr', tr)
  await sendImage(3, 'quad_bl', bl)
  await sendImage(4, 'quad_br', br)
}
async function sendCounterQuad(data: Uint8Array): Promise<void> {
  await sendImage(4, 'quad_br', data)
}

async function setupContainers(): Promise<void> {
  const bridge = await getBridge()
  await bridge.createStartUpPageContainer(new CreateStartUpPageContainer({
    containerTotalNum: 5,
    textObject: [
      new TextContainerProperty({
        xPosition: 0, yPosition: 0, width: DISPLAY_W, height: DISPLAY_H,
        borderWidth: 0, borderColor: 0, paddingLength: 0,
        containerID: 5, containerName: 'evt', content: '', isEventCapture: 1,
      }),
    ],
    imageObject: [
      new ImageContainerProperty({ xPosition: IMG_OFFSET_X,          yPosition: IMG_OFFSET_Y,          width: QUAD_W, height: QUAD_H, containerID: 1, containerName: 'quad_tl' }),
      new ImageContainerProperty({ xPosition: IMG_OFFSET_X + QUAD_W, yPosition: IMG_OFFSET_Y,          width: QUAD_W, height: QUAD_H, containerID: 2, containerName: 'quad_tr' }),
      new ImageContainerProperty({ xPosition: IMG_OFFSET_X,          yPosition: IMG_OFFSET_Y + QUAD_H, width: QUAD_W, height: QUAD_H, containerID: 3, containerName: 'quad_bl' }),
      new ImageContainerProperty({ xPosition: IMG_OFFSET_X + QUAD_W, yPosition: IMG_OFFSET_Y + QUAD_H, width: QUAD_W, height: QUAD_H, containerID: 4, containerName: 'quad_br' }),
    ],
  }))
  await delay(600)
}

function updateCounterFast(count: number, isTasbih: boolean): void {
  enqueueRender(async () => {
    const gen = renderGeneration
    let data: Uint8Array
    if (isTasbih) {
      data = renderTasbihCounterQuad(count)
    } else if (mode === 'zikr') {
      data = renderZikrCounterQuad(count)
    } else if (mode === 'dhikr') {
      const dhikr = azkarList[dhikrIndex]
      data = renderDhikrCounterQuad(count, dhikr ? dhikr.count : 0)
    } else {
      data = renderCounterQuad(count, 0)
    }
    if (gen !== renderGeneration) return
    await sendCounterQuad(data)
  })
}

function resumeRender(): void {
  enqueueRender(async () => {
    await ensureFontLoaded()
    const gen = renderGeneration
    let quads: [Uint8Array, Uint8Array, Uint8Array, Uint8Array]
    switch (mode) {
      case 'menu':     quads = renderMenuQuads();     break
      case 'dhikr':    quads = renderDhikrQuads();    break
      case 'zikr_sel': quads = renderZikrSelQuads();  break
      case 'zikr':     quads = renderZikrQuads();     break
      case 'tasbih':   quads = renderTasbihQuads();   break
      case 'complete': quads = renderCompleteQuads(); break
      default:         quads = renderMenuQuads()
    }
    if (gen !== renderGeneration) return
    await sendQuads(quads)
    // After full render on tasbih/zikr, immediately paint the counter into the bottom-right quad
    // so it is never blank waiting for the first tap
    if (mode === 'tasbih') await sendCounterQuad(renderTasbihCounterQuad(tasbihCount))
    else if (mode === 'zikr') await sendCounterQuad(renderZikrCounterQuad(zikrTapCount))
  })
}

// Bookmark
const BM_KEY = 'noor_azkar_v2_bookmark'
function saveBookmark(): void {
  try { localStorage.setItem(BM_KEY, JSON.stringify({ session, dhikrIndex, tapCount })) } catch (_) {}
}
function loadBookmark(): void {
  try {
    const raw = localStorage.getItem(BM_KEY)
    if (!raw) return
    const bm = JSON.parse(raw)
    if (bm.session === 'morning' || bm.session === 'evening') {
      session    = bm.session
      azkarList  = session === 'morning' ? MORNING_AZKAR : EVENING_AZKAR
      dhikrIndex = Math.min(bm.dhikrIndex ?? 0, azkarList.length - 1)
      tapCount   = bm.tapCount ?? 0
    }
  } catch (_) {}
}

// G2 single-tap fix (same as Noor Quran / Noor Prayer)
function resolveEventType(event: any): number | null {
  const candidates = [
    event?.jsonData?.eventType,
    event?.textEvent?.eventType,
    event?.sysEvent?.eventType,
    event?.eventType,
    event?.data?.eventType,
  ]
  for (const raw of candidates) {
    if (raw === undefined || raw === null) continue
    const resolved = OsEventTypeList.fromJson(raw)
    if (resolved !== null && resolved !== undefined) return resolved as number
    if (typeof raw === 'number') return raw
  }
  if (
    (event?.sysEvent?.eventSource !== undefined || event?.jsonData?.eventSource !== undefined) &&
    event?.sysEvent?.eventType === undefined &&
    event?.jsonData?.eventType === undefined
  ) return 0
  return null
}

function enterSection(): void {
  switch (menuIndex) {
    case 0: session = 'morning'; azkarList = MORNING_AZKAR; dhikrIndex = 0; tapCount = 0; loadBookmark(); mode = 'dhikr'; break
    case 1: session = 'evening'; azkarList = EVENING_AZKAR; dhikrIndex = 0; tapCount = 0; loadBookmark(); mode = 'dhikr'; break
    case 2: zikrSelIndex = 0; mode = 'zikr_sel'; break
    case 3: tasbihCount = 0; mode = 'tasbih'; break
  }
  resumeRender()
}

function incrementDhikr(): void {
  const dhikr = azkarList[dhikrIndex]
  if (!dhikr) return
  tapCount++
  if (tapCount >= dhikr.count) {
    dhikrIndex++; tapCount = 0
    if (dhikrIndex >= azkarList.length) {
      mode = 'complete'; resumeRender()
      setTimeout(() => getBridge().then(b => b.shutDownPageContainer(1)).catch(() => {}), 3000)
      return
    }
    saveBookmark(); resumeRender()  // advance to next dhikr — full redraw
    return
  }
  saveBookmark(); resumeRender()
}

async function setupNavigation(): Promise<void> {
  const bridge = await getBridge()
  bridge.onEvenHubEvent((event: any) => {
    const eventType = resolveEventType(event)
    if (eventType === null) return
    const now = Date.now()
    const isTap = eventType === 0 || eventType === 3
    if (isTap && (now - lastEventTime) < EVENT_DEBOUNCE_MS) return
    if (isTap) lastEventTime = now

    switch (eventType) {
      case 1: { // swipe right
        const t = Date.now()
        if (t - lastSwipeTime < SWIPE_DEBOUNCE_MS) break
        lastSwipeTime = t
        if (mode === 'menu')     { menuIndex = (menuIndex - 1 + MENU_ITEMS.length) % MENU_ITEMS.length; resumeRender() }
        else if (mode === 'dhikr')    { if (dhikrIndex > 0) { dhikrIndex--; tapCount = 0; saveBookmark(); resumeRender() } }
        else if (mode === 'zikr_sel') { if (zikrSelIndex > 0) { zikrSelIndex--; resumeRender() } }
        else if (mode === 'tasbih' || mode === 'zikr') {
          if (resetPending) {
            // Second swipe — confirmed reset
            clearResetPending()
            if (mode === 'tasbih') { tasbihCount = 0 } else { zikrTapCount = 0 }
            resumeRender()
          } else {
            // First swipe — show confirmation prompt
            resetPending = true
            enqueueRender(async () => { await sendCounterQuad(renderResetConfirmQuad()) })
            resetPendingTimer = setTimeout(() => {
              // Timed out — cancel reset, restore normal counter
              clearResetPending()
              updateCounterFast(mode === 'tasbih' ? tasbihCount : zikrTapCount, mode === 'tasbih')
            }, RESET_CONFIRM_MS)
          }
        }
        break
      }
      case 2: { // swipe left
        const t = Date.now()
        if (t - lastSwipeTime < SWIPE_DEBOUNCE_MS) break
        lastSwipeTime = t
        if (mode === 'menu')     { menuIndex = (menuIndex + 1) % MENU_ITEMS.length; resumeRender() }
        else if (mode === 'dhikr')    { if (dhikrIndex < azkarList.length - 1) { dhikrIndex++; tapCount = 0; saveBookmark(); resumeRender() } }
        else if (mode === 'zikr_sel') { if (zikrSelIndex < GENERAL_ZIKR.length - 1) { zikrSelIndex++; resumeRender() } }
        break
      }
      case 0: { // single tap
        if (mode === 'menu')     { enterSection() }
        else if (mode === 'dhikr')    { incrementDhikr() }
        else if (mode === 'zikr_sel') { zikrTapCount = 0; mode = 'zikr'; resumeRender() }
        else if (mode === 'zikr') {
          if (resetPending) { clearResetPending(); updateCounterFast(zikrTapCount, false) }
          else { zikrTapCount++; updateCounterFast(zikrTapCount, false) }
        }
        else if (mode === 'tasbih') {
          if (resetPending) { clearResetPending(); updateCounterFast(tasbihCount, true) }
          else { tasbihCount++; updateCounterFast(tasbihCount, true) }
        }
        break
      }
      case 3: { // double tap
        if (mode === 'menu') { bridge.shutDownPageContainer(1) }
        else if (mode === 'dhikr')    { mode = 'menu'; menuIndex = session === 'evening' ? 1 : 0; resumeRender() }
        else if (mode === 'tasbih')   { mode = 'menu'; menuIndex = 3; resumeRender() }
        else if (mode === 'zikr')     { mode = 'zikr_sel'; resumeRender() }
        else if (mode === 'zikr_sel') { mode = 'menu'; menuIndex = 2; resumeRender() }
        break
      }
      case 4: { // foreground resume — re-init containers to fix freeze after inactivity
        fontLoaded = false
        setupContainers().then(() => {
          resumeRender()
          setTimeout(() => resumeRender(), 900)
        }).catch(() => {
          resumeRender()
        })
        break
      }
    }
  })
}

// Register companion UI bridge EARLY so it responds even during init
;(window as any).noor = {
  setSession(s: string) {
    if (s === 'morning')      { menuIndex = 0; session = 'morning'; azkarList = MORNING_AZKAR; dhikrIndex = 0; tapCount = 0; mode = 'dhikr' }
    else if (s === 'evening') { menuIndex = 1; session = 'evening'; azkarList = EVENING_AZKAR; dhikrIndex = 0; tapCount = 0; mode = 'dhikr' }
    else if (s === 'zikr')    { menuIndex = 2; zikrSelIndex = 0; mode = 'zikr_sel' }
    else if (s === 'tasbih')  { menuIndex = 3; tasbihCount = 0; mode = 'tasbih' }
    else                      { mode = 'menu' }
    saveBookmark(); resumeRender()
  },
  getStatus() {
    return { mode, session, dhikrIndex, tapCount, total: azkarList.length, zikrTapCount, tasbihCount }
  },
  exit() {
    getBridge().then(b => b.shutDownPageContainer(0)).catch(() => {})
  },
  reregister() {
    setupNavigation().catch(() => {})
    resumeRender()
  },
}

async function main(): Promise<void> {
  try {
    console.log('[Azkar] Starting v2.0.5...')
    fontLoaded = false
    const bridge = await getBridge()
    await new Promise<void>((resolve) => {
      const unsub = bridge.onLaunchSource(async () => { unsub(); loadBookmark(); resolve() })
      setTimeout(() => resolve(), 2000)
    })
    await setupContainers()
    await delay(600)
    resumeRender()
    setTimeout(() => resumeRender(), 900)
    setTimeout(() => resumeRender(), 2000)
    await setupNavigation()
    try {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
      let lastSeq = -1
      worker.onmessage = (e: MessageEvent) => {
        const { seq } = e.data
        if (lastSeq >= 0 && seq - lastSeq > 1) { fontLoaded = false; setTimeout(() => resumeRender(), 500) }
        lastSeq = seq
      }
      worker.onerror = (err) => console.warn('[Azkar] Worker error:', err.message)
    } catch (_) {
      window.addEventListener('focus', () => { fontLoaded = false; setTimeout(() => resumeRender(), 500) })
    }
    // Smart heartbeat every 8s — keeps BLE bridge alive after inactivity.
    // On tasbih/zikr: only re-send the counter quad (no flicker).
    // On all other screens: full re-render.
    setInterval(() => {
      if (mode === 'tasbih') {
        enqueueRender(async () => { await sendCounterQuad(renderTasbihCounterQuad(tasbihCount)) })
      } else if (mode === 'zikr') {
        enqueueRender(async () => { await sendCounterQuad(renderZikrCounterQuad(zikrTapCount)) })
      } else {
        resumeRender()
      }
    }, 8000)
    console.log('[Azkar] Ready.')
  } catch (e: any) {
    console.error('[Azkar] Fatal:', e)
  }
}

main()

// (window.noor bridge registered above main() for early availability)
