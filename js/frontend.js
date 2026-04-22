"use strict"

/* ----------------------------------------------------------------
 * PassGen — Mobile Boarding Pass Generator
 *
 * Generates an Apple Wallet–style boarding pass and uses the WASM
 * barcode generator (exposed as Module.run) to produce the IATA
 * BCBP-compatible Aztec / PDF417 barcode shown on the pass.
 *
 * Passes can be saved to localStorage and recalled from the UI.
 * ---------------------------------------------------------------- */

/* global Module, Html5Qrcode, textOut */

const STORAGE_KEY = "passgen.savedPasses.v1";

const fldDef = {
	bookRef: { pad: 7 },
	from:    { pad: 3 },
	to:      { pad: 3 },
	fOp:     { pad: 3 },
	fNum:    { pad: 5 },
	seqNum:  { pad: 4 },
};

/* Airline presets with brand colors. Purely cosmetic. */
const AIRLINE_PRESETS = [
	{ id: "custom",    name: "Custom",             code: "",   bg: "#0f172a", fg: "#ffffff", accent: "#38bdf8" },
	{ id: "lufthansa", name: "Lufthansa",          code: "LH", bg: "#05164d", fg: "#ffffff", accent: "#ffad00" },
	{ id: "delta",     name: "Delta",              code: "DL", bg: "#003366", fg: "#ffffff", accent: "#e51937" },
	{ id: "united",    name: "United",             code: "UA", bg: "#002244", fg: "#ffffff", accent: "#3399cc" },
	{ id: "american",  name: "American Airlines",  code: "AA", bg: "#0078d2", fg: "#ffffff", accent: "#d40f14" },
	{ id: "emirates",  name: "Emirates",           code: "EK", bg: "#d31334", fg: "#ffffff", accent: "#ffffff" },
	{ id: "british",   name: "British Airways",    code: "BA", bg: "#075aaa", fg: "#ffffff", accent: "#e1173f" },
	{ id: "airfrance", name: "Air France",         code: "AF", bg: "#002157", fg: "#ffffff", accent: "#ef2922" },
	{ id: "klm",       name: "KLM",                code: "KL", bg: "#00a1de", fg: "#ffffff", accent: "#ff6a13" },
	{ id: "singapore", name: "Singapore Airlines", code: "SQ", bg: "#14375f", fg: "#ffffff", accent: "#f9a51a" },
	{ id: "ana",       name: "ANA",                code: "NH", bg: "#13448f", fg: "#ffffff", accent: "#00a4e4" },
	{ id: "qantas",    name: "Qantas",             code: "QF", bg: "#e10a0a", fg: "#ffffff", accent: "#ffffff" },
	{ id: "jal",       name: "Japan Airlines",     code: "JL", bg: "#b70f1c", fg: "#ffffff", accent: "#ffffff" },
	{ id: "turkish",   name: "Turkish Airlines",   code: "TK", bg: "#c70a0c", fg: "#ffffff", accent: "#ffffff" },
	{ id: "swiss",     name: "SWISS",              code: "LX", bg: "#c8102e", fg: "#ffffff", accent: "#ffffff" },
	{ id: "alaska",    name: "Alaska Airlines",    code: "AS", bg: "#01426a", fg: "#ffffff", accent: "#41b6e6" },
	{ id: "southwest", name: "Southwest",          code: "WN", bg: "#304cb2", fg: "#ffffff", accent: "#f9b612" },
	{ id: "jetblue",   name: "JetBlue",            code: "B6", bg: "#00338d", fg: "#ffffff", accent: "#00a9e0" },
	{ id: "airnz",     name: "Air New Zealand",    code: "NZ", bg: "#1a1a1a", fg: "#ffffff", accent: "#00b6de" },
	{ id: "cathay",    name: "Cathay Pacific",     code: "CX", bg: "#006564", fg: "#ffffff", accent: "#b4975a" },
];

const CLASS_LABEL = {
	Y: "ECONOMY",
	W: "PREMIUM ECONOMY",
	C: "BUSINESS",
	F: "FIRST",
};

let currentPassId = null;  // null = unsaved new pass
let ctx = null;
let runNative = null;      // Module.cwrap of the WASM run
let textIn = "";
let html5QrScanner = null; // lazy Html5Qrcode instance

/* ---------- Start ---------- */

function start() {
	runNative = Module.cwrap("run", null, ["number", "string", "number", "number"]);
	ctx = document.getElementById("theimg3").getContext("2d");

	populateAirlinePresets();

	// Wire image re-render when barcode finishes loading
	document.getElementById("theimg2").onload = function () {
		const img = this;
		const canvas = document.getElementById("theimg3");
		canvas.width = img.width;
		canvas.height = img.height;
		ctx.drawImage(img, 0, 0);
	};

	// Load from URL params if present, else default sample pass
	const urlSearchParams = new URLSearchParams(window.location.search);
	const params = Object.fromEntries(urlSearchParams.entries());

	let pass;
	if (params.id) {
		const all = loadAllPasses();
		pass = all.find((p) => p.id === params.id) || defaultPass();
		currentPassId = pass.id ?? null;
	} else if (Object.keys(params).length > 0) {
		pass = Object.assign(defaultPass(), params);
	} else {
		pass = defaultPass();
	}

	loadPassIntoForm(pass);
	renderSavedList();
	onPassInput(); // render
}

/* ---------- Default & presets ---------- */

function defaultPass() {
	const today = new Date();
	const dateStr = today.toISOString().slice(0, 10);
	return {
		id: null,
		airlineName: "Lufthansa",
		airlineCode: "LH",
		airlineColor: "#05164d",
		airlineAccent: "#ffad00",
		firstName: "John",
		lastName: "Doe",
		bookRef: "XYZ123",
		seqNum: String(100 + Math.floor(Math.random() * 899)).padStart(4, "0"),
		from: "HAM",
		fromCity: "Hamburg",
		to: "FRA",
		toCity: "Frankfurt",
		fNum: "1234",
		date: dateStr,
		departTime: "14:30",
		arriveTime: "15:45",
		boardingTime: "13:50",
		seat: "35A",
		cls: "Y",
		gate: "A12",
		terminal: "2",
		group: "4",
		barcodeType: 0,
		symSize: 11,
	};
}

function populateAirlinePresets() {
	const sel = document.getElementById("airlinePreset");
	sel.innerHTML = "";
	AIRLINE_PRESETS.forEach((p) => {
		const opt = document.createElement("option");
		opt.value = p.id;
		opt.textContent = p.name;
		sel.appendChild(opt);
	});
}

function applyAirlinePreset() {
	const id = document.getElementById("airlinePreset").value;
	const preset = AIRLINE_PRESETS.find((p) => p.id === id);
	if (!preset || preset.id === "custom") {
		onPassInput();
		return;
	}
	document.getElementById("airlineNameEd").value = preset.name;
	document.getElementById("fOpEd").value = preset.code;
	document.getElementById("airlineColorEd").value = preset.bg;
	document.getElementById("airlineAccentEd").value = preset.accent;
	onPassInput();
}

/* ---------- Form <-> Pass data ---------- */

function loadPassIntoForm(p) {
	document.getElementById("airlineNameEd").value = p.airlineName || "";
	document.getElementById("fOpEd").value = (p.airlineCode || p.fOp || "").toUpperCase();
	document.getElementById("airlineColorEd").value = p.airlineColor || "#05164d";
	document.getElementById("airlineAccentEd").value = p.airlineAccent || "#ffad00";

	document.getElementById("firstNameEd").value = p.firstName || "";
	document.getElementById("lastNameEd").value = p.lastName || "";
	document.getElementById("bookRefEd").value = (p.bookRef || "").toUpperCase();
	document.getElementById("seqNumEd").value = p.seqNum || "0000";

	document.getElementById("fromEd").value = (p.from || "").toUpperCase();
	document.getElementById("fromCityEd").value = p.fromCity || "";
	document.getElementById("toEd").value = (p.to || "").toUpperCase();
	document.getElementById("toCityEd").value = p.toCity || "";

	document.getElementById("fNumEd").value = (p.fNum || "").toUpperCase();
	document.getElementById("dateEd").value = p.date || "";
	document.getElementById("departTimeEd").value = p.departTime || "";
	document.getElementById("arriveTimeEd").value = p.arriveTime || "";
	document.getElementById("boardingTimeEd").value = p.boardingTime || "";
	document.getElementById("seatNumEd").value = (p.seat || "").toUpperCase();
	document.getElementById("classSel").value = p.cls || "Y";
	document.getElementById("gateEd").value = (p.gate || "").toUpperCase();
	document.getElementById("terminalEd").value = p.terminal || "";
	document.getElementById("groupEd").value = p.group || "";

	document.getElementById("codeTypeSel").value = String(p.barcodeType ?? 0);
	document.getElementById("symSize").value = p.symSize ?? 11;

	// try to pick matching preset
	const match = AIRLINE_PRESETS.find(
		(preset) =>
			preset.id !== "custom" &&
			preset.code.toUpperCase() === (p.airlineCode || "").toUpperCase() &&
			preset.bg.toLowerCase() === (p.airlineColor || "").toLowerCase()
	);
	document.getElementById("airlinePreset").value = match ? match.id : "custom";
}

function readPassFromForm() {
	return {
		id: currentPassId,
		airlineName: document.getElementById("airlineNameEd").value.trim(),
		airlineCode: document.getElementById("fOpEd").value.toUpperCase().trim(),
		airlineColor: document.getElementById("airlineColorEd").value,
		airlineAccent: document.getElementById("airlineAccentEd").value,

		firstName: document.getElementById("firstNameEd").value.trim(),
		lastName: document.getElementById("lastNameEd").value.trim(),
		bookRef: document.getElementById("bookRefEd").value.toUpperCase().trim(),
		seqNum: document.getElementById("seqNumEd").value.trim(),

		from: document.getElementById("fromEd").value.toUpperCase().trim(),
		fromCity: document.getElementById("fromCityEd").value.trim(),
		to: document.getElementById("toEd").value.toUpperCase().trim(),
		toCity: document.getElementById("toCityEd").value.trim(),

		fNum: document.getElementById("fNumEd").value.toUpperCase().trim(),
		date: document.getElementById("dateEd").value,
		departTime: document.getElementById("departTimeEd").value,
		arriveTime: document.getElementById("arriveTimeEd").value,
		boardingTime: document.getElementById("boardingTimeEd").value,
		seat: document.getElementById("seatNumEd").value.toUpperCase().trim(),
		cls: document.getElementById("classSel").value || "Y",
		gate: document.getElementById("gateEd").value.toUpperCase().trim(),
		terminal: document.getElementById("terminalEd").value.trim(),
		group: document.getElementById("groupEd").value.trim(),

		barcodeType: parseInt(document.getElementById("codeTypeSel").value, 10) || 0,
		symSize: parseInt(document.getElementById("symSize").value, 10) || 11,
	};
}

/* ---------- Main input handler ---------- */

function onPassInput() {
	errclear();
	const p = readPassFromForm();
	validate(p);
	renderPass(p);
	renderBarcode(p);
}

function validate(p) {
	if (p.lastName.length > 18) err("Last name longer than 18 characters");
	if ((p.firstName + "/" + p.lastName).length > 20) err("First + last name longer than 20 characters");
	for (const [key, def] of Object.entries(fldDef)) {
		const val = keyToFormVal(p, key);
		if (val && val.length > def.pad) err(`${key} longer than ${def.pad} characters`);
	}
}

function keyToFormVal(p, key) {
	switch (key) {
		case "bookRef": return p.bookRef;
		case "from":    return p.from;
		case "to":      return p.to;
		case "fOp":     return p.airlineCode;
		case "fNum":    return p.fNum;
		case "seqNum":  return p.seqNum;
	}
	return "";
}

/* ---------- Pass rendering (UI) ---------- */

function renderPass(p) {
	const passEl = document.getElementById("pass");
	passEl.style.setProperty("--pass-bg", p.airlineColor);
	passEl.style.setProperty("--pass-accent", p.airlineAccent);
	passEl.style.setProperty("--pass-fg", readableFg(p.airlineColor));
	passEl.classList.toggle("pdf417", p.barcodeType === 1);

	setText("passAirlineCode", p.airlineCode || "--");
	setText("passAirlineName", (p.airlineName || "AIRLINE").toUpperCase());

	setText("passFromCode", p.from || "---");
	setText("passFromCity", p.fromCity || "Origin");
	setText("passToCode", p.to || "---");
	setText("passToCity", p.toCity || "Destination");

	setText("passDepartTime", p.departTime || "--:--");
	setText("passArriveTime", p.arriveTime || "--:--");
	setText("passDate", formatDateShort(p.date));
	setText("passBoarding", p.boardingTime || "--:--");

	const nameLine = [p.lastName, p.firstName].filter(Boolean).join(" / ").toUpperCase() || "—";
	setText("passName", nameLine);
	setText("passFlight", `${p.airlineCode || ""} ${p.fNum || ""}`.trim() || "—");
	setText("passSeat", p.seat || "—");
	setText("passGate", p.gate || "—");
	setText("passClass", CLASS_LABEL[p.cls] || p.cls || "—");
	setText("passTerminal", p.terminal || "—");
	setText("passGroup", p.group || "—");
	setText("passBookRef", p.bookRef || "—");
	setText("passSeqLabel", p.seqNum ? `SEQ · ${p.seqNum}` : "SEQ · ----");

	// If no date/time at all, dim
	passEl.style.opacity = (p.from && p.to && p.airlineCode && p.fNum && p.seat) ? "1" : "0.92";
}

function setText(id, value) {
	const el = document.getElementById(id);
	if (el) el.textContent = value;
}

function formatDateShort(dateStr) {
	if (!dateStr) return "—";
	const [y, m, d] = dateStr.split("-").map((s) => parseInt(s, 10));
	if (!y || !m || !d) return "—";
	const months = ["JAN","FEB","MAR","APR","MAY","JUN","JUL","AUG","SEP","OCT","NOV","DEC"];
	return `${String(d).padStart(2,"0")} ${months[m - 1]}`;
}

/* compute contrasting foreground for colored background */
function readableFg(hex) {
	const c = hex.replace("#", "");
	if (c.length !== 6) return "#fff";
	const r = parseInt(c.substring(0, 2), 16);
	const g = parseInt(c.substring(2, 4), 16);
	const b = parseInt(c.substring(4, 6), 16);
	// relative luminance
	const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
	return lum > 0.65 ? "#111" : "#fff";
}

/* ---------- Barcode generation ---------- */

function renderBarcode(p) {
	if (!runNative) return;

	const dayOfY = p.date ? dayOfYearFromISO(p.date) : 0;
	const nameField = `${p.lastName}/${p.firstName}`;

	textIn =
		"M1" +
		upPadRight(nameField, 20) +
		"E" +
		upPadRight(p.bookRef, fldDef.bookRef.pad) +
		upPadRight(p.from, fldDef.from.pad) +
		upPadRight(p.to, fldDef.to.pad) +
		upPadRight(p.airlineCode, fldDef.fOp.pad) +
		upPadRight(p.fNum, fldDef.fNum.pad) +
		padLeft(String(dayOfY), 3) +
		(p.cls || "Y") +
		padLeft(p.seat, 4) +
		padLeft(p.seqNum, 4) +
		" 100";

	document.getElementById("textEdit").innerHTML = textIn;

	const ecc = 0;
	const ssize = p.symSize || (p.barcodeType === 1 ? 6 : 11);

	try {
		runNative(p.barcodeType, textIn, ecc, ssize);
	} catch (e) {
		err("Barcode engine error — check inputs");
		console.error(e);
		return;
	}

	// eslint-disable-next-line no-undef
	if (typeof textOut !== "string" || !textOut) return;
	// eslint-disable-next-line no-undef
	const b = new Blob([textOut], { type: "image/svg+xml" });
	const reader = new FileReader();
	reader.onload = (e) => {
		document.getElementById("theimg2").src = e.target.result;
	};
	reader.readAsDataURL(b);
}

function upPadRight(s, n) {
	s = (s || "").toUpperCase();
	while (s.length < n) s = s + " ";
	return s.substr(0, n);
}
function padLeft(s, n) {
	s = (s || "").toString().toUpperCase();
	while (s.length < n) s = "0" + s;
	return s.substr(0, n);
}
function dayOfYearFromISO(iso) {
	const [y, m, d] = iso.split("-").map((x) => parseInt(x, 10));
	const now = new Date(y, m - 1, d, 1, 0, 0);
	const start = new Date(y, 0, 1, 0, 0);
	const diff = now - start;
	return Math.floor(diff / (1000 * 60 * 60 * 24)) + 1;
}

/* ---------- Error helpers ---------- */

function errclear() {
	const e = document.getElementById("errMsg");
	e.textContent = "";
	e.style.display = "none";
}
function err(msg) {
	const e = document.getElementById("errMsg");
	if (e.textContent) return; // show first error only
	e.textContent = msg;
	e.style.display = "block";
}

/* ---------- Modals ---------- */

function openModal(id) {
	document.getElementById(id).classList.add("open");
	if (id === "saved-modal") renderSavedList();
}
function closeModal(id) {
	document.getElementById(id).classList.remove("open");
}

/* ---------- LocalStorage ---------- */

function loadAllPasses() {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (!raw) return [];
		const arr = JSON.parse(raw);
		return Array.isArray(arr) ? arr : [];
	} catch {
		return [];
	}
}

function saveAllPasses(arr) {
	localStorage.setItem(STORAGE_KEY, JSON.stringify(arr));
	updateSavedBadge(arr.length);
}

function updateSavedBadge(n) {
	const b = document.getElementById("savedBadge");
	if (n > 0) {
		b.textContent = String(n);
		b.classList.remove("hide");
	} else {
		b.classList.add("hide");
	}
}

function saveCurrentPass() {
	const p = readPassFromForm();
	const all = loadAllPasses();

	if (!currentPassId) {
		p.id = "pass_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
		p.createdAt = Date.now();
		p.updatedAt = p.createdAt;
		all.unshift(p);
		currentPassId = p.id;
	} else {
		const idx = all.findIndex((x) => x.id === currentPassId);
		p.id = currentPassId;
		p.updatedAt = Date.now();
		if (idx >= 0) {
			p.createdAt = all[idx].createdAt || Date.now();
			all[idx] = p;
		} else {
			p.createdAt = Date.now();
			all.unshift(p);
		}
	}

	saveAllPasses(all);
	renderSavedList();
	flashSaved();
}

function flashSaved() {
	const btn = document.getElementById("saveBtn");
	btn.style.background = "rgba(14, 165, 233, 0.35)";
	setTimeout(() => { btn.style.background = ""; }, 400);
}

function newPass() {
	currentPassId = null;
	loadPassIntoForm(defaultPass());
	onPassInput();
	openModal("edit-modal");
}

function loadPassById(id) {
	const all = loadAllPasses();
	const p = all.find((x) => x.id === id);
	if (!p) return;
	currentPassId = p.id;
	loadPassIntoForm(p);
	onPassInput();
	closeModal("saved-modal");
}

function deletePassById(id, ev) {
	if (ev) ev.stopPropagation();
	const all = loadAllPasses().filter((x) => x.id !== id);
	saveAllPasses(all);
	if (currentPassId === id) currentPassId = null;
	renderSavedList();
}

function renderSavedList() {
	const all = loadAllPasses();
	updateSavedBadge(all.length);

	const listEl = document.getElementById("savedList");
	const emptyEl = document.getElementById("savedEmpty");

	listEl.innerHTML = "";
	if (all.length === 0) {
		emptyEl.style.display = "block";
		return;
	}
	emptyEl.style.display = "none";

	all.forEach((p) => {
		const item = document.createElement("div");
		item.className = "saved-item";
		item.onclick = () => loadPassById(p.id);

		const swatch = document.createElement("div");
		swatch.className = "saved-item-swatch";
		swatch.style.background = p.airlineColor || "#05164d";

		const body = document.createElement("div");
		body.className = "saved-item-body";

		const route = document.createElement("div");
		route.className = "saved-item-route";
		route.innerHTML =
			`<span>${escapeHtml(p.from || "---")}</span>` +
			`<span class="arrow">→</span>` +
			`<span>${escapeHtml(p.to || "---")}</span>` +
			`<span class="arrow" style="margin-left:8px;font-size:12px;">${escapeHtml(
				[p.airlineCode, p.fNum].filter(Boolean).join(" ")
			)}</span>`;

		const meta = document.createElement("div");
		meta.className = "saved-item-meta";
		const passenger = [p.lastName, p.firstName].filter(Boolean).join(" / ") || "—";
		meta.innerHTML =
			`<span>${escapeHtml(passenger)}</span>` +
			`<span>${escapeHtml(formatDateShort(p.date))}</span>` +
			(p.seat ? `<span>Seat ${escapeHtml(p.seat)}</span>` : "");

		body.appendChild(route);
		body.appendChild(meta);

		const del = document.createElement("button");
		del.className = "saved-item-delete";
		del.title = "Delete pass";
		del.innerHTML = `<span class="mdi--trash"></span>`;
		del.onclick = (ev) => deletePassById(p.id, ev);

		item.appendChild(swatch);
		item.appendChild(body);
		item.appendChild(del);
		listEl.appendChild(item);
	});
}

function escapeHtml(s) {
	return (s || "").toString().replace(/[&<>"']/g, (c) => ({
		"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
	}[c]));
}

/* ---------- Barcode format switch ---------- */

function typeUpdate() {
	const t = parseInt(document.getElementById("codeTypeSel").value, 10);
	document.getElementById("symSize").value = t === 0 ? 11 : 6;
	onPassInput();
}

/* ---------- Scan existing boarding-pass barcode ---------- */
/*
 * Parses an IATA BCBP "M1" string and populates the form.
 *
 *  Offset  Length  Field
 *  ------  ------  -------------------------
 *   0       2      Format code ("M1")
 *   2       20     Passenger name (LAST/FIRST, space padded)
 *   22      1      Beginning of electronic ticket marker ("E")
 *   23      7      Booking reference
 *   30      3      From airport IATA
 *   33      3      To airport IATA
 *   36      3      Airline (operating) code
 *   39      5      Flight number
 *   44      3      Day of year (Julian)
 *   47      1      Class
 *   48      4      Seat
 *   52      4      Sequence number
 *   56      1      Passenger status (often "1")
 *   57+            Conditional items (variable)
 */
function loadQRCode(inputEl) {
	errclear();
	if (!inputEl.files || inputEl.files.length === 0) return;

	if (!html5QrScanner) {
		try {
			html5QrScanner = new Html5Qrcode("reader");
		} catch (e) {
			err("QR scanning unavailable");
			console.error(e);
			return;
		}
	}

	html5QrScanner
		.scanFile(inputEl.files[0], false)
		.then((raw) => {
			const parsed = parseBcbp(raw);
			if (!parsed) {
				err("Could not parse boarding-pass data from image");
				return;
			}
			applyScannedPass(parsed);
		})
		.catch((msg) => {
			err("Could not read barcode — crop image tightly around the code");
			console.warn("Scan error:", msg);
		})
		.finally(() => {
			inputEl.value = ""; // allow re-selecting same file
		});
}

function parseBcbp(raw) {
	if (!raw || typeof raw !== "string") return null;
	const s = raw;
	if (s.length < 56 || s.substring(0, 2) !== "M1") {
		// Not a BCBP-formatted string
		return null;
	}

	const name    = s.substring(2, 22);
	const bookRef = s.substring(23, 30).trim();
	const from    = s.substring(30, 33).trim();
	const to      = s.substring(33, 36).trim();
	const fOp     = s.substring(36, 39).trim();
	const fNum    = s.substring(39, 44).trim();
	const dayStr  = s.substring(44, 47).trim();
	const cls     = s.substring(47, 48).trim();
	const seat    = s.substring(48, 52).replace(/^0+/, "").trim();
	const seqNum  = s.substring(52, 56).trim();

	const [lastName = "", firstName = ""] = name.trim().split("/");
	const dayOfYear = parseInt(dayStr.replace(/^0+/, "") || "0", 10);
	const dateISO = dayOfYear > 0 ? isoDateFromDayOfYear(dayOfYear) : "";

	return {
		firstName: firstName.trim(),
		lastName: lastName.trim(),
		bookRef,
		from,
		to,
		airlineCode: fOp,
		fNum,
		date: dateISO,
		cls: (cls === "M" || cls === "") ? "Y" : cls,
		seat,
		seqNum,
	};
}

function isoDateFromDayOfYear(day) {
	const year = new Date().getFullYear();
	const d = new Date(year, 0, day);
	const m = String(d.getMonth() + 1).padStart(2, "0");
	const dd = String(d.getDate()).padStart(2, "0");
	return `${d.getFullYear()}-${m}-${dd}`;
}

/* Populate form + apply airline preset when we recognize the code. */
function applyScannedPass(scanned) {
	// Basic fields from the barcode
	document.getElementById("firstNameEd").value = scanned.firstName;
	document.getElementById("lastNameEd").value  = scanned.lastName;
	document.getElementById("bookRefEd").value   = scanned.bookRef;
	document.getElementById("fromEd").value      = scanned.from;
	document.getElementById("toEd").value        = scanned.to;
	document.getElementById("fOpEd").value       = scanned.airlineCode;
	document.getElementById("fNumEd").value      = scanned.fNum;
	document.getElementById("seatNumEd").value   = scanned.seat;
	document.getElementById("seqNumEd").value    = scanned.seqNum;
	if (scanned.date) document.getElementById("dateEd").value = scanned.date;
	if (scanned.cls)  document.getElementById("classSel").value = scanned.cls;

	// If we recognize the airline code, apply its colors + name
	const preset = AIRLINE_PRESETS.find(
		(p) => p.id !== "custom" && p.code.toUpperCase() === scanned.airlineCode.toUpperCase()
	);
	if (preset) {
		document.getElementById("airlineNameEd").value   = preset.name;
		document.getElementById("airlineColorEd").value  = preset.bg;
		document.getElementById("airlineAccentEd").value = preset.accent;
		document.getElementById("airlinePreset").value   = preset.id;
	} else {
		document.getElementById("airlinePreset").value = "custom";
	}

	// Scanned passes are a new (unsaved) pass until explicitly saved.
	currentPassId = null;
	onPassInput();
	openModal("edit-modal");
}
