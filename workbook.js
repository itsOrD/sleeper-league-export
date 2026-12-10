/*
 * Turns the tables from sleeper-export.js into one formatted Excel workbook (.xlsx):
 * an overview sheet that links to the rest, one sheet per table with a frozen
 * header, filter arrows, banded rows and typed cells, and a column guide.
 * It opens the same way in Excel, Google Sheets and Numbers.
 *
 * The file is written directly (an .xlsx is a zip of XML files), so there is
 * nothing to load besides this script. Works in the browser and in Node 18+.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./sleeper-export.js"));
  else root.SleeperWorkbook = factory(root.SleeperExport);
})(typeof self !== "undefined" ? self : this, function (SX) {
  "use strict";

  const MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const ACCENT = "FF0B6E5F";
  const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const NS_PKG = "http://schemas.openxmlformats.org/package/2006";

  // Cell styles, by their index in styles.xml (see stylesXml below).
  const STYLE = { plain: 0, header: 1, int: 2, num: 3, pct: 4, date: 5, id: 6, title: 7, muted: 8, bold: 9, link: 10, count: 11 };
  const DXF = { win: 0, loss: 1, band: 2 };
  const RESULT_COLUMNS = new Set(["outcome", "median_outcome"]);

  // ---- XML helpers ----------------------------------------------------------

  const xml = (value) => String(value)
    .replace(/[^\x09\x0A\x0D\x20-퟿-�\u{10000}-\u{10FFFF}]/gu, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  /** Spreadsheet column letter for a 1-based index: 1 -> A, 27 -> AA. */
  function letter(n) {
    let s = "";
    for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    return s;
  }

  const text = (value, style) => ({ t: "s", v: String(value), s: style || STYLE.plain });
  const number = (value, style) => ({ t: "n", v: value, s: style || STYLE.plain });

  function cellXml(cell, ref) {
    if (!cell) return "";
    const style = cell.s ? ` s="${cell.s}"` : "";
    if (cell.t === "n") return `<c r="${ref}"${style}><v>${cell.v}</v></c>`;
    const space = /^\s|\s$/.test(cell.v) ? ' xml:space="preserve"' : "";
    return `<c r="${ref}"${style} t="inlineStr"><is><t${space}>${xml(cell.v)}</t></is></c>`;
  }

  /**
   * One worksheet. sheet: { name, rows: [[cell]], widths: [n], freeze: {x, y}, headerRow,
   *   filter: "A1:C9", rules: [xml], links: [{ ref, target, label }] }
   * The order of the elements below is fixed by the file format.
   */
  function sheetXml(sheet, isFirst) {
    const columns = Math.max(1, ...sheet.rows.map((r) => r.length));
    const out = [XML_HEAD, `<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">`];
    out.push(`<sheetPr><tabColor rgb="${ACCENT}"/></sheetPr>`);
    out.push(`<dimension ref="A1:${letter(columns)}${Math.max(1, sheet.rows.length)}"/>`);

    const freeze = sheet.freeze || {};
    let pane = "";
    if (freeze.x && freeze.y) {
      const corner = `${letter(freeze.x + 1)}${freeze.y + 1}`;
      pane = `<pane xSplit="${freeze.x}" ySplit="${freeze.y}" topLeftCell="${corner}" activePane="bottomRight" state="frozen"/>` +
        `<selection pane="topRight" activeCell="${letter(freeze.x + 1)}1" sqref="${letter(freeze.x + 1)}1"/>` +
        `<selection pane="bottomLeft" activeCell="A${freeze.y + 1}" sqref="A${freeze.y + 1}"/>` +
        `<selection pane="bottomRight" activeCell="${corner}" sqref="${corner}"/>`;
    } else if (freeze.y) {
      pane = `<pane ySplit="${freeze.y}" topLeftCell="A${freeze.y + 1}" activePane="bottomLeft" state="frozen"/>` +
        `<selection pane="bottomLeft" activeCell="A${freeze.y + 1}" sqref="A${freeze.y + 1}"/>`;
    }
    out.push(`<sheetViews><sheetView${isFirst ? ' tabSelected="1"' : ""} workbookViewId="0">${pane}</sheetView></sheetViews>`);
    out.push('<sheetFormatPr defaultRowHeight="15"/>');
    out.push(`<cols>${sheet.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>`);

    out.push("<sheetData>");
    sheet.rows.forEach((row, r) => {
      const height = r + 1 === sheet.headerRow ? ' ht="22" customHeight="1"' : "";
      out.push(`<row r="${r + 1}"${height}>${row.map((cell, c) => cellXml(cell, `${letter(c + 1)}${r + 1}`)).join("")}</row>`);
    });
    out.push("</sheetData>");

    if (sheet.filter) out.push(`<autoFilter ref="${sheet.filter}"/>`);
    for (const rule of sheet.rules || []) out.push(rule);
    if (sheet.links && sheet.links.length) {
      out.push(`<hyperlinks>${sheet.links.map((l) => `<hyperlink ref="${l.ref}" location="${xml(l.target)}" display="${xml(l.label)}"/>`).join("")}</hyperlinks>`);
    }
    out.push('<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>');
    out.push("</worksheet>");
    return out.join("");
  }

  function stylesXml() {
    const font = (inner) => `<font>${inner}<sz val="11"/><name val="Calibri"/><family val="2"/></font>`;
    const fonts = [
      font(""),                                                   // 0 body
      font('<b/><color rgb="FFFFFFFF"/>'),                        // 1 header
      '<font><b/><sz val="18"/><name val="Calibri"/><family val="2"/></font>', // 2 title
      font('<color rgb="FF5D6673"/>'),                            // 3 muted
      font("<b/>"),                                               // 4 bold
      font(`<b/><u/><color rgb="${ACCENT}"/>`),                   // 5 link
    ];
    const fills = [
      '<fill><patternFill patternType="none"/></fill>',
      '<fill><patternFill patternType="gray125"/></fill>',
      `<fill><patternFill patternType="solid"><fgColor rgb="${ACCENT}"/><bgColor indexed="64"/></patternFill></fill>`,
    ];
    const xf = (numFmt, fontId, fillId, align) =>
      `<xf numFmtId="${numFmt}" fontId="${fontId}" fillId="${fillId}" borderId="0" xfId="0"` +
      `${numFmt ? ' applyNumberFormat="1"' : ""}${fontId ? ' applyFont="1"' : ""}${fillId ? ' applyFill="1"' : ""}` +
      `${align ? ` applyAlignment="1"><alignment ${align}/></xf>` : "/>"}`;
    const cellXfs = [
      xf(0, 0, 0),                                        // plain
      xf(0, 1, 2, 'horizontal="left" vertical="center"'), // header
      xf(1, 0, 0),                                        // int: 0
      xf(2, 0, 0),                                        // num: 0.00
      xf(164, 0, 0),                                      // pct: 0.0%
      xf(165, 0, 0),                                      // date: yyyy-mm-dd
      xf(49, 0, 0),                                       // id: text
      xf(0, 2, 0),                                        // title
      xf(0, 3, 0),                                        // muted
      xf(0, 4, 0),                                        // bold
      xf(0, 5, 0),                                        // link
      xf(1, 0, 0, 'horizontal="left"'),                   // count
    ];
    const dxf = (fontInner, fill) =>
      `<dxf>${fontInner ? `<font>${fontInner}</font>` : ""}<fill><patternFill patternType="solid"><fgColor rgb="${fill}"/><bgColor rgb="${fill}"/></patternFill></fill></dxf>`;
    const dxfs = [
      dxf(`<b/><color rgb="${ACCENT}"/>`, "FFDCF3EC"),    // win
      dxf('<b/><color rgb="FFA3271F"/>', "FFFBE4E1"),     // loss
      dxf("", "FFF1F4F7"),                                // band
    ];
    return `${XML_HEAD}<styleSheet xmlns="${NS_MAIN}">` +
      '<numFmts count="2"><numFmt numFmtId="164" formatCode="0.0%"/><numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd"/></numFmts>' +
      `<fonts count="${fonts.length}">${fonts.join("")}</fonts>` +
      `<fills count="${fills.length}">${fills.join("")}</fills>` +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      `<cellXfs count="${cellXfs.length}">${cellXfs.join("")}</cellXfs>` +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      `<dxfs count="${dxfs.length}">${dxfs.join("")}</dxfs>` +
      "</styleSheet>";
  }

  // ---- Sheets ---------------------------------------------------------------

  /** The table's key column first, so it can stay frozen while the rest scrolls. */
  function orderedColumns(table) {
    const pinned = table.columns.find((c) => c.key === table.pin);
    return pinned ? [pinned, ...table.columns.filter((c) => c !== pinned)] : table.columns;
  }

  function dataCell(column, value) {
    if (value === "" || value == null) return null;
    switch (column.type) {
      case "int": return number(value, STYLE.int);
      case "num": return number(value, STYLE.num);
      case "pct": return number(value, STYLE.pct);
      case "date": { // days since 1899-12-30, which is how spreadsheets store dates
        const [y, m, d] = String(value).split("-").map(Number);
        return number(Date.UTC(y, m - 1, d) / 86400000 + 25569, STYLE.date);
      }
      case "id": return typeof value === "number" ? number(value, STYLE.int) : text(value, STYLE.id); // long IDs stay text so nothing rounds them
      default: return typeof value === "number" ? number(value) : text(value);
    }
  }

  function displayLength(column, value) {
    if (value === "" || value == null) return 0;
    if (column.type === "num") return Number(value).toFixed(2).length;
    if (column.type === "pct") return 6;
    if (column.type === "date") return 10;
    return String(value).length;
  }

  function tableSheet(table) {
    const columns = orderedColumns(table);
    const rows = [columns.map((c) => text(SX.columnLabel(c.key), STYLE.header))];
    for (const row of table.rows) rows.push(columns.map((c) => dataCell(c, row[c.key])));
    const widths = columns.map((c) => {
      let width = SX.columnLabel(c.key).length + 4; // room for the filter arrow
      for (let i = 0; i < table.rows.length && i < 400; i++) width = Math.max(width, displayLength(c, table.rows[i][c.key]) + 2);
      return Math.min(Math.max(width, 7), 44);
    });

    const lastRow = rows.length, lastColumn = letter(columns.length);
    const rules = [];
    if (table.rows.length) {
      // Win/loss colours first so they sit on top of the banding.
      let priority = 1;
      columns.forEach((c, i) => {
        if (!RESULT_COLUMNS.has(c.key)) return;
        const col = letter(i + 1);
        rules.push(`<conditionalFormatting sqref="${col}2:${col}${lastRow}">` +
          `<cfRule type="cellIs" dxfId="${DXF.win}" priority="${priority++}" operator="equal"><formula>"W"</formula></cfRule>` +
          `<cfRule type="cellIs" dxfId="${DXF.loss}" priority="${priority++}" operator="equal"><formula>"L"</formula></cfRule>` +
          "</conditionalFormatting>");
      });
      // Banding as a rule rather than painted cells, so it survives sorting.
      rules.push(`<conditionalFormatting sqref="A2:${lastColumn}${lastRow}">` +
        `<cfRule type="expression" dxfId="${DXF.band}" priority="${priority++}"><formula>MOD(ROW(),2)=1</formula></cfRule></conditionalFormatting>`);
    }
    return { name: table.title, rows, widths, freeze: { x: 1, y: 1 }, headerRow: 1, filter: `A1:${lastColumn}${lastRow}`, rules };
  }

  function overviewSheet(data, tables) {
    const first = data.leagues[0], last = data.leagues[data.leagues.length - 1];
    const seasons = data.leagues.length > 1 ? `${last.season} to ${first.season} seasons` : `${first.season} season`;
    const scope = data.playoffsOnly ? " Playoff weeks only: Games and Lineups leave out the regular season." : "";
    const rows = [[text(first.name, STYLE.title)], [text(`${seasons}. Pulled from Sleeper on ${data.generatedAt.slice(0, 10)}.${scope}`, STYLE.muted)]];
    const standings = data.tables.find((t) => t.key === "standings");
    for (const c of standings ? standings.rows.filter((r) => r.final_place === 1) : []) {
      rows.push([text(`${c.season} champion: ${c.team_name} (${c.manager})`, STYLE.bold)]);
    }
    rows.push([]);
    rows.push([text("Sheet", STYLE.header), text("Rows", STYLE.header), text("What it has", STYLE.header)]);
    const headerRow = rows.length, links = [];
    const linkRow = (title, count, blurb) => {
      rows.push([text(title, STYLE.link), count == null ? null : number(count, STYLE.count), text(blurb)]);
      links.push({ ref: `A${rows.length}`, target: `'${title}'!A1`, label: title });
    };
    for (const t of tables) linkRow(t.title, t.rows.length, t.blurb);
    linkRow("Columns", null, "What every column on every sheet means.");
    rows.push([]);
    for (const tip of [
      "Every sheet has filter arrows on its header row: use them to sort, or to show one team, one week or just the playoffs.",
      "The header row and the first column stay in place while you scroll.",
      "Wins and losses are shaded green and red. Long ID numbers are stored as text so nothing rounds them.",
    ]) rows.push([text(tip, STYLE.muted)]);
    return { name: "Overview", rows, widths: [20, 10, 100], headerRow, links };
  }

  function columnGuideSheet(tables) {
    const rows = [["Sheet", "Column", "CSV name", "Meaning"].map((h) => text(h, STYLE.header))];
    for (const t of tables) for (const c of orderedColumns(t)) rows.push([text(t.title), text(SX.columnLabel(c.key)), text(c.key), text(c.desc)]);
    return { name: "Columns", rows, widths: [16, 26, 24, 110], freeze: { y: 1 }, headerRow: 1, filter: `A1:D${rows.length}` };
  }

  // ---- Zip container --------------------------------------------------------

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  /** Deflate where the platform can; otherwise the file is stored uncompressed, which is still a valid zip. */
  async function deflate(bytes) {
    if (typeof CompressionStream === "undefined") return null;
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch (err) {
      return null;
    }
  }

  /** files: [{ name, content (string) }] -> zip bytes. */
  async function zip(files) {
    const encoder = new TextEncoder();
    const parts = [], central = [];
    let offset = 0;
    for (const file of files) {
      const name = encoder.encode(file.name), raw = encoder.encode(file.content);
      const packed = await deflate(raw);
      const body = packed && packed.length < raw.length ? packed : raw;
      const method = body === raw ? 0 : 8;
      const fields = (signature, extra) => {
        const head = new DataView(new ArrayBuffer(extra));
        let at = 0;
        const u16 = (v) => { head.setUint16(at, v, true); at += 2; };
        const u32 = (v) => { head.setUint32(at, v, true); at += 4; };
        return { head, u16, u32, start: () => u32(signature) };
      };
      const common = (w) => {
        w.u16(20); w.u16(0x0800); w.u16(method); // version needed, UTF-8 names, compression
        w.u16(0); w.u16(0x21);                   // time 00:00, date 1980-01-01 (keeps output repeatable)
        w.u32(crc32(raw)); w.u32(body.length); w.u32(raw.length);
        w.u16(name.length); w.u16(0);
      };
      const local = fields(0x04034b50, 30);
      local.start(); common(local);
      const entry = fields(0x02014b50, 46);
      entry.start(); entry.u16(20); common(entry);
      entry.u16(0); entry.u16(0); entry.u16(0); entry.u32(0); entry.u32(offset);
      parts.push(new Uint8Array(local.head.buffer), name, body);
      central.push(new Uint8Array(entry.head.buffer), name);
      offset += 30 + name.length + body.length;
    }
    const centralSize = central.reduce((n, p) => n + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, centralSize, true); end.setUint32(16, offset, true);
    const all = [...parts, ...central, new Uint8Array(end.buffer)];
    const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of all) { out.set(p, at); at += p.length; }
    return out;
  }

  // ---- Workbook -------------------------------------------------------------

  /** Build the workbook from SleeperExport.exportLeague's result. Returns the .xlsx file's bytes (Uint8Array). */
  async function buildWorkbook(data) {
    const tables = data.tables.filter((t) => t.rows.length);
    const sheets = [overviewSheet(data, tables), ...tables.map(tableSheet), columnGuideSheet(tables)];
    const type = "application/vnd.openxmlformats-officedocument.spreadsheetml";

    // Excel expects a hidden name for each filtered range.
    const names = sheets.map((s, i) => (s.filter
      ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${xml(`'${s.name}'!$A$1:$${s.filter.split(":")[1].replace(/(\d+)$/, "$$$1")}`)}</definedName>` : "")).join("");
    const files = [
      { name: "[Content_Types].xml", content: `${XML_HEAD}<Types xmlns="${NS_PKG}/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        `<Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/>` +
        sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${type}.worksheet+xml"/>`).join("") +
        `<Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/></Types>` },
      { name: "_rels/.rels", content: `${XML_HEAD}<Relationships xmlns="${NS_PKG}/relationships">` +
        `<Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
      { name: "xl/workbook.xml", content: `${XML_HEAD}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
        '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="12000"/></bookViews>' +
        `<sheets>${sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets>` +
        `${names ? `<definedNames>${names}</definedNames>` : ""}</workbook>` },
      { name: "xl/_rels/workbook.xml.rels", content: `${XML_HEAD}<Relationships xmlns="${NS_PKG}/relationships">` +
        sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="${NS_REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("") +
        `<Relationship Id="rId${sheets.length + 1}" Type="${NS_REL}/styles" Target="styles.xml"/></Relationships>` },
      { name: "xl/styles.xml", content: stylesXml() },
      ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, content: sheetXml(s, i === 0) })),
    ];
    return zip(files);
  }

  return { buildWorkbook, MIME };
});
