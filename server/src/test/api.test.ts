import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import { createApp } from '../app.js';
import { parseTrustProxy } from '../config.js';
import { assertSafePublicUrl, isPrivateOrReservedIp, safeFetchBuffer, singlePinnedRequest } from '../services/net.js';

// Minimal valid 2-page PDF buffer with %PDF-1.4, /Type /Pages /Count 2, and %%EOF
function makeMinimalPdf(pages = 2): Buffer {
  const body = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count ${pages} >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj
xref
0 4
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000119 00000 n 
trailer << /Size 4 /Root 1 0 R >>
startxref
190
%%EOF
`;
  return Buffer.from(body, 'latin1');
}

// Minimal valid 1x1 PNG buffer
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

// Build a real 2-sheet .xlsx workbook matching the user's exact format (元器件库 + 照片大图 + hyperlinks + drawing image)
async function makeSampleWorkbookXlsx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
</Types>`,
  );
  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="元器件库" sheetId="1" r:id="rId1"/>
    <sheet name="照片大图" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`,
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
</Relationships>`,
  );

  const strings = [
    '序号', '元件', '型号/规格', '封装', '数量', '位置/备注', '记录日期', '照片（点击看大图）',
    'P沟道MOSFET', 'AO3401，丝印 A19T', 'SOT-23', '型号按丝印推定，待确认', '2026-12-29',
    '贴片电容', '100nF X7R 50V ±10%', '0603', '照片标签录入', '查看大图',
    '1uF X7R 25V ±10%', '0805',
    '单排母', '50Pin 1.27mm间距 镀金', '直插', '5条', '淘宝订单录入',
    '发光二极管 LED', '红/黄/蓝/绿四色', '每色10，共40',
    '贴片电阻', '0603贴片电阻（全阻值）', '齐全', '常用阻值都有',
    '压缩弹簧', '304不锈钢 线径0.3×外径5×长5mm', '-', '订单录入',
    '照片 42D5',
  ];
  const sIdx = (s: string) => strings.indexOf(s);
  zip.file(
    'xl/sharedStrings.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">
${strings.map((s) => `  <si><t>${s}</t></si>`).join('\n')}
</sst>`,
  );

  const cellS = (ref: string, val: string) => `<c r="${ref}" t="s"><v>${sIdx(val)}</v></c>`;
  const cellN = (ref: string, num: number) => `<c r="${ref}"><v>${num}</v></c>`;

  zip.file(
    'xl/worksheets/sheet1.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">${cellS('A1', '序号')}${cellS('B1', '元件')}${cellS('C1', '型号/规格')}${cellS('D1', '封装')}${cellS('E1', '数量')}${cellS('F1', '位置/备注')}${cellS('G1', '记录日期')}${cellS('H1', '照片（点击看大图）')}</row>
    <row r="2">${cellN('A2', 1)}${cellS('B2', 'P沟道MOSFET')}${cellS('C2', 'AO3401，丝印 A19T')}${cellS('D2', 'SOT-23')}${cellN('E2', 9)}${cellS('F2', '型号按丝印推定，待确认')}${cellS('G2', '2026-12-29')}</row>
    <row r="3">${cellN('A3', 2)}${cellS('B3', '贴片电容')}${cellS('C3', '100nF X7R 50V ±10%')}${cellS('D3', '0603')}${cellN('E3', 100)}${cellS('F3', '照片标签录入')}${cellS('G3', '2026-12-29')}${cellS('H3', '查看大图')}</row>
    <row r="4">${cellN('A4', 3)}${cellS('B4', '贴片电容')}${cellS('C4', '1uF X7R 25V ±10%')}${cellS('D4', '0805')}${cellN('E4', 50)}${cellS('F4', '照片标签录入')}${cellS('G4', '2026-12-29')}${cellS('H4', '查看大图')}</row>
    <row r="5">${cellN('A5', 4)}${cellS('B5', '单排母')}${cellS('C5', '50Pin 1.27mm间距 镀金')}${cellS('D5', '直插')}${cellS('E5', '5条')}${cellS('F5', '淘宝订单录入')}${cellS('G5', '2026-12-29')}</row>
    <row r="6">${cellN('A6', 5)}${cellS('B6', '发光二极管 LED')}${cellS('C6', '红/黄/蓝/绿四色')}${cellS('D6', '0805')}${cellS('E6', '每色10，共40')}${cellS('F6', '照片标签录入')}${cellS('G6', '2026-12-29')}</row>
    <row r="7">${cellN('A7', 6)}${cellS('B7', '贴片电阻')}${cellS('C7', '0603贴片电阻（全阻值）')}${cellS('D7', '0603')}${cellS('E7', '齐全')}${cellS('F7', '常用阻值都有')}${cellS('G7', '2026-12-29')}</row>
    <row r="8">${cellN('A8', 7)}${cellS('B8', '压缩弹簧')}${cellS('C8', '304不锈钢 线径0.3×外径5×长5mm')}${cellS('D8', '-')}${cellN('E8', 20)}${cellS('F8', '订单录入')}${cellS('G8', '2026-12-29')}</row>
  </sheetData>
  <hyperlinks>
    <hyperlink ref="H3:H4" location="'照片大图'!A3"/>
  </hyperlinks>
</worksheet>`,
  );

  zip.file(
    'xl/worksheets/sheet2.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheetData>
    <row r="3">${cellS('A3', '照片 42D5')}</row>
  </sheetData>
  <drawing r:id="rId1"/>
</worksheet>`,
  );
  zip.file(
    'xl/worksheets/_rels/sheet2.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>
</Relationships>`,
  );
  zip.file(
    'xl/drawings/drawing1.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <xdr:twoCellAnchor>
    <xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>3</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:to><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>20</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
    <xdr:pic>
      <xdr:blipFill><a:blip r:embed="rId1"/></xdr:blipFill>
    </xdr:pic>
  </xdr:twoCellAnchor>
</xdr:wsDr>`,
  );
  zip.file(
    'xl/drawings/_rels/drawing1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>
</Relationships>`,
  );
  zip.file('xl/media/image1.png', TINY_PNG);

  return zip.generateAsync({ type: 'nodebuffer' });
}

test('PartVault full end-to-end backend, datasheet, Excel migration, and MCP verification', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'partvault-test-'));
  const instance = createApp({ dataDir: tmpDir, cookieSecure: 'false' });
  const server = instance.app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', () => resolve());
    server.once('error', reject);
  });
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  let adminCookie = '';

  async function req(
    pathname: string,
    opts: { method?: string; body?: unknown; headers?: Record<string, string>; useAdmin?: boolean } = {},
  ) {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.useAdmin && adminCookie) {
      headers.cookie = adminCookie;
    }
    let body: BodyInit | undefined;
    if (opts.body instanceof FormData) {
      body = opts.body;
    } else if (opts.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const res = await fetch(`${baseUrl}${pathname}`, {
      method: opts.method ?? 'GET',
      headers,
      body,
    });
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : await res.arrayBuffer();
    return { status: res.status, headers: res.headers, data };
  }

  try {
    // 1. Auth setup & login flow
    const s0 = await req('/api/v1/auth/status');
    assert.equal(s0.status, 200);
    assert.equal((s0.data as { initialized: boolean }).initialized, false);

    const unauth = await req('/api/v1/components');
    assert.equal(unauth.status, 401);

    const setupRes = await req('/api/v1/auth/setup', { method: 'POST', body: { password: 'secret-password-123' } });
    assert.equal(setupRes.status, 200);
    const setCookie = setupRes.headers.get('set-cookie');
    assert.ok(setCookie && setCookie.includes('pv_session='));
    adminCookie = setCookie.split(';')[0];

    const badLogin = await req('/api/v1/auth/login', { method: 'POST', body: { password: 'wrong' } });
    assert.equal(badLogin.status, 401);

    // 2. Create read_write and read-only agent tokens
    const rwTokRes = await req('/api/v1/auth/tokens', {
      method: 'POST',
      useAdmin: true,
      body: { name: 'Antigravity-Agent', permission: 'read_write' },
    });
    assert.equal(rwTokRes.status, 201);
    const agentToken = (rwTokRes.data as { plainToken: string }).plainToken;
    assert.ok(agentToken.startsWith('pv_'));

    const roTokRes = await req('/api/v1/auth/tokens', {
      method: 'POST',
      useAdmin: true,
      body: { name: 'ReadOnly-Bot', permission: 'read' },
    });
    assert.equal(roTokRes.status, 201);
    const readOnlyToken = (roTokRes.data as { plainToken: string }).plainToken;

    // Read-only token cannot create
    const roDenied = await req('/api/v1/components', {
      method: 'POST',
      headers: { Authorization: `Bearer ${readOnlyToken}` },
      body: { name: 'Test', partNumber: 'T1' },
    });
    assert.equal(roDenied.status, 403);

    // 3. Agent creates component with marking, specs, stock, low-stock threshold
    const createRes = await req('/api/v1/components', {
      method: 'POST',
      headers: { Authorization: `Bearer ${agentToken}` },
      body: {
        name: 'DC-DC降压芯片',
        partNumber: 'LMR14030SDDAR',
        manufacturer: 'Texas Instruments',
        marking: '14030',
        categoryId: 'cat-power',
        packageType: 'SOIC-8',
        specs: { 输入电压: '4V-40V', 最大电流: '3.5A' },
        tags: ['降压', '40V'],
        quantity: 10,
        minStock: 5,
        location: 'A-01',
        needsDatasheet: true,
        needsVerification: false,
      },
    });
    assert.equal(createRes.status, 201);
    const comp = createRes.data as { id: string; quantity: number };
    assert.equal(comp.quantity, 10);

    // Search by marking & spec filter
    const searchMarking = await req('/api/v1/components?q=14030&specKey=最大电流&specValue=3.5A', {
      headers: { Authorization: `Bearer ${readOnlyToken}` },
    });
    assert.equal(searchMarking.status, 200);
    assert.equal((searchMarking.data as { total: number }).total, 1);

    // 4. Stock adjustment triggers lowStock & audit rollback restores exact stock
    const outRes = await req(`/api/v1/components/${comp.id}/stock`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${agentToken}` },
      body: { changeType: 'out', amount: 6, reason: '打样板焊接领用' },
    });
    assert.equal(outRes.status, 200);
    assert.equal((outRes.data as { quantity: number; isLowStock: boolean }).quantity, 4);
    assert.equal((outRes.data as { isLowStock: boolean }).isLowStock, true);

    const auditRes = await req('/api/v1/audit?actorType=agent', { useAdmin: true });
    assert.equal(auditRes.status, 200);
    const stockLog = (auditRes.data as { items: Array<{ id: string; action: string; actorName: string }> }).items.find(
      (i) => i.action === 'component.stock_adjust',
    );
    assert.ok(stockLog);
    assert.equal(stockLog.actorName, 'Antigravity-Agent');

    const rbRes = await req(`/api/v1/audit/${stockLog.id}/rollback`, { method: 'POST', useAdmin: true });
    assert.equal(rbRes.status, 200);

    const afterRb = await req(`/api/v1/components/${comp.id}`, { useAdmin: true });
    assert.equal((afterRb.data as { quantity: number; isLowStock: boolean }).quantity, 10);
    assert.equal((afterRb.data as { isLowStock: boolean }).isLowStock, false);

    // 5. Official Datasheet validation, SSRF guard, upload, streaming, and bookmarks/notes
    const fakePdfFd = new FormData();
    fakePdfFd.append('file', new Blob(['<html><body>Blocked</body></html>'], { type: 'application/pdf' }), 'fake.pdf');
    const badPdfRes = await req(`/api/v1/components/${comp.id}/datasheets/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${agentToken}` },
      body: fakePdfFd,
    });
    assert.equal(badPdfRes.status, 400);

    const ssrfRes = await req(`/api/v1/components/${comp.id}/datasheets/fetch-url`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${agentToken}` },
      body: { url: 'http://127.0.0.1:8080/internal.pdf' },
    });
    assert.equal(ssrfRes.status, 400);

    const realPdfFd = new FormData();
    realPdfFd.append('file', new Blob([new Uint8Array(makeMinimalPdf(2))], { type: 'application/pdf' }), 'LMR14030.pdf');
    realPdfFd.append('title', 'LMR14030 Official Datasheet');
    realPdfFd.append('version', 'Rev E');
    realPdfFd.append('sourceUrl', 'https://www.ti.com/lit/ds/symlink/lmr14030.pdf');
    const goodPdfRes = await req(`/api/v1/components/${comp.id}/datasheets/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${agentToken}` },
      body: realPdfFd,
    });
    assert.equal(goodPdfRes.status, 201);
    const ds = goodPdfRes.data as { id: string; sourceTier: string; pageCount: number | null; isPrimary: boolean };
    assert.equal(ds.sourceTier, 'official');
    assert.equal(ds.pageCount, 2);
    assert.equal(ds.isPrimary, true);

    const streamRes = await req(`/api/v1/datasheets/${ds.id}/file`, { useAdmin: true });
    assert.equal(streamRes.status, 200);
    assert.ok(streamRes.headers.get('content-type')?.includes('application/pdf'));

    // Bookmarks & Notes CRUD
    const noteRes = await req(`/api/v1/datasheets/${ds.id}/notes`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${agentToken}` },
      body: { pageNumber: 2, title: '引脚定义 Pinout', content: 'EN 引脚悬空默认开启，建议接分压电阻控制 UVLO', color: 'amber' },
    });
    assert.equal(noteRes.status, 201);
    const notesList = await req(`/api/v1/datasheets/${ds.id}/notes`, { useAdmin: true });
    assert.equal((notesList.data as { items: Array<{ pageNumber: number }> }).items[0].pageNumber, 2);

    // 6. Soft-delete recycle bin & restore
    const delRes = await req(`/api/v1/components/${comp.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${agentToken}` },
    });
    assert.equal(delRes.status, 200);

    const trashRes = await req('/api/v1/trash', { useAdmin: true });
    assert.equal((trashRes.data as { components: Array<{ id: string }> }).components.length, 1);

    const restoreRes = await req(`/api/v1/trash/components/${comp.id}/restore`, { method: 'POST', useAdmin: true });
    assert.equal(restoreRes.status, 200);

    // 7. 2-Sheet Excel Migration with Embedded Photo Hyperlinks
    const xlsxBuf = await makeSampleWorkbookXlsx();
    const previewFd = new FormData();
    previewFd.append('file', new Blob([new Uint8Array(xlsxBuf)]), '元器件库.xlsx');
    const previewRes = await req('/api/v1/settings/excel-import/preview', {
      method: 'POST',
      useAdmin: true,
      body: previewFd,
    });
    assert.equal(previewRes.status, 200);
    const preview = previewRes.data as {
      totalRows: number;
      uniqueImagesFound: number;
      linkedRowsCount: number;
      rows: Array<{ name: string; marking: string; needsVerification: boolean; needsDatasheet: boolean; quantity: number | null; quantityUnit: string; stockNote: string; imageFound: boolean }>;
    };
    assert.equal(preview.totalRows, 7);
    assert.equal(preview.uniqueImagesFound, 1);
    assert.equal(preview.linkedRowsCount, 2);

    const ao3401 = preview.rows.find((r) => r.name === 'P沟道MOSFET')!;
    assert.equal(ao3401.marking, 'A19T');
    assert.equal(ao3401.needsVerification, true);

    const headerRow = preview.rows.find((r) => r.name === '单排母')!;
    assert.equal(headerRow.quantity, 5);
    assert.equal(headerRow.quantityUnit, '条');

    const ledRow = preview.rows.find((r) => r.name === '发光二极管 LED')!;
    assert.equal(ledRow.quantity, 40);
    assert.equal(ledRow.stockNote, '每色10，共40');

    const resKit = preview.rows.find((r) => r.name === '贴片电阻')!;
    assert.equal(resKit.quantity, null);
    assert.equal(resKit.stockNote, '齐全');

    const springRow = preview.rows.find((r) => r.name === '压缩弹簧')!;
    assert.equal(springRow.needsDatasheet, false);

    const commitFd = new FormData();
    commitFd.append('file', new Blob([new Uint8Array(xlsxBuf)]), '元器件库.xlsx');
    commitFd.append('skipDuplicates', 'true');
    const commitRes = await req('/api/v1/settings/excel-import/commit', {
      method: 'POST',
      useAdmin: true,
      body: commitFd,
    });
    assert.equal(commitRes.status, 200);
    const commitData = commitRes.data as { imported: number; skipped: number; imagesAttached: number };
    assert.equal(commitData.imported, 7);
    assert.equal(commitData.imagesAttached, 2);

    // Verify deduplicated image file on disk (only 1 PNG file even though 2 rows linked to it!)
    const storedImages = fs.readdirSync(instance.config.imagesDir);
    assert.equal(storedImages.length, 1);

    // Re-importing skips all 7 duplicates
    const commitFd2 = new FormData();
    commitFd2.append('file', new Blob([new Uint8Array(xlsxBuf)]), '元器件库.xlsx');
    commitFd2.append('skipDuplicates', 'true');
    const commitRes2 = await req('/api/v1/settings/excel-import/commit', {
      method: 'POST',
      useAdmin: true,
      body: commitFd2,
    });
    assert.equal((commitRes2.data as { imported: number; skipped: number }).imported, 0);
    assert.equal((commitRes2.data as { skipped: number }).skipped, 7);

    // 8. Streamable HTTP MCP Endpoint Verification
    async function mcpCall(token: string, body: unknown) {
      const res = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      // Streamable HTTP may return SSE `data: {...}` or direct JSON
      if (res.headers.get('content-type')?.includes('text/event-stream')) {
        const dataLines = text
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trim())
          .filter(Boolean);
        return { status: res.status, json: JSON.parse(dataLines[dataLines.length - 1]) };
      }
      return { status: res.status, json: JSON.parse(text) };
    }

    const mcpList = await mcpCall(agentToken, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    });
    assert.equal(mcpList.status, 200);
    const toolNames = (mcpList.json.result.tools as Array<{ name: string }>).map((t) => t.name);
    assert.ok(toolNames.includes('search_components'));
    assert.ok(toolNames.includes('fetch_datasheet_from_url'));
    assert.ok(toolNames.includes('add_datasheet_note'));
    assert.ok(toolNames.includes('list_missing_datasheets'));

    const mcpMissing = await mcpCall(agentToken, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'list_missing_datasheets', arguments: {} },
    });
    assert.equal(mcpMissing.status, 200);
    assert.equal(mcpMissing.json.result.isError, undefined);
    const missingParsed = JSON.parse(mcpMissing.json.result.content[0].text) as { items: Array<{ name: string }> };
    // AO3401, 单排母, LED need datasheets; 压缩弹簧 & 电阻/电容 do not; LMR14030 already has one!
    assert.ok(missingParsed.items.some((i) => i.name === 'P沟道MOSFET'));
    assert.ok(!missingParsed.items.some((i) => i.name === '压缩弹簧'));
    assert.ok(!missingParsed.items.some((i) => i.name === 'DC-DC降压芯片'));

    // Read-only token calling MCP write tool gets clean isError
    const mcpRoWrite = await mcpCall(readOnlyToken, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'create_component', arguments: { name: 'X', partNumber: 'Y' } },
    });
    assert.equal(mcpRoWrite.status, 200);
    assert.equal(mcpRoWrite.json.result.isError, true);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    instance.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Security & Integrity Regressions: SSRF IPv6/NAT64, login rate-limit/len, audit diff rollback, shared image GC, primary datasheet invariant, category validation, Excel whole-col hyperlink', async () => {
  // 1. Direct SSRF IPv6-mapped / IPv4-translated / NAT64 / bracketed tests
  const privateVectors = [
    '127.0.0.1',
    '169.254.169.254',
    '10.0.0.1',
    '172.16.0.1',
    '192.168.1.1',
    '100.64.0.1',
    '::1',
    '0:0:0:0:0:0:0:1',
    '::ffff:7f00:1',
    '::ffff:a9fe:a9fe',
    '::ffff:127.0.0.1',
    '::ffff:0:127.0.0.1',
    '64:ff9b::127.0.0.1',
    '64:ff9b:1::1',
    '::127.0.0.1',
    '2002:7f00:0001::1',
    'fc00::1',
    'fe80::1',
  ];
  for (const ip of privateVectors) {
    assert.equal(isPrivateOrReservedIp(ip), true, `Expected private/reserved IP to be blocked: ${ip}`);
  }
  assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);
  assert.equal(isPrivateOrReservedIp('2606:4700:4700::1111'), false);

  for (const badUrl of [
    'http://[::ffff:0:127.0.0.1]/a.pdf',
    'http://[64:ff9b::127.0.0.1]/a.pdf',
    'http://[::ffff:7f00:1]/a.pdf',
    'http://[::ffff:a9fe:a9fe]/latest/meta-data/',
    'http://[0:0:0:0:0:0:0:1]/a.pdf',
  ]) {
    await assert.rejects(() => assertSafePublicUrl(badUrl), /禁止访问/, `Expected URL to be rejected: ${badUrl}`);
  }

  // Verify pinned safeFetchBuffer follows 302 redirect cleanly
  const mockRemote = http.createServer((req, res) => {
    if (req.url === '/redir') {
      res.writeHead(302, { Location: '/ok.pdf' });
      res.end('redirecting');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/pdf' });
    res.end(makeMinimalPdf(1));
  });
  await new Promise<void>((resolve) => mockRemote.listen(0, '127.0.0.1', resolve));
  const mockPort = (mockRemote.address() as AddressInfo).port;
  try {
    const fetched = await safeFetchBuffer(`http://127.0.0.1:${mockPort}/redir`, {
      maxBytes: 1024 * 1024,
      allowUnsafeLocalForTests: true,
    });
    assert.ok(fetched.buffer.toString('latin1').startsWith('%PDF-'));
    assert.ok(fetched.finalUrl.endsWith('/ok.pdf'));
  } finally {
    mockRemote.closeAllConnections?.();
    await new Promise<void>((resolve) => mockRemote.close(() => resolve()));
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'partvault-reg-'));
  const instance = createApp({ dataDir: tmpDir, cookieSecure: 'false' });
  const server = instance.app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', () => resolve());
    server.once('error', reject);
  });
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  let adminCookie = '';

  async function req(
    pathname: string,
    opts: { method?: string; body?: unknown; headers?: Record<string, string>; useAdmin?: boolean } = {},
  ) {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.useAdmin && adminCookie) headers.cookie = adminCookie;
    let body: BodyInit | undefined;
    if (opts.body instanceof FormData) {
      body = opts.body;
    } else if (opts.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const res = await fetch(`${baseUrl}${pathname}`, { method: opts.method ?? 'GET', headers, body });
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : await res.arrayBuffer();
    return { status: res.status, headers: res.headers, data };
  }

  try {
    const setup = await req('/api/v1/auth/setup', { method: 'POST', body: { password: 'admin-password-ok' } });
    assert.equal(setup.status, 200);
    adminCookie = setup.headers.get('set-cookie')!.split(';')[0];

    // 2. Login password length cap (>200 chars rejected 400 immediately) + rate-limit/lockout (429)
    const hugePass = await req('/api/v1/auth/login', {
      method: 'POST',
      body: { password: 'x'.repeat(201) },
    });
    assert.equal(hugePass.status, 400);

    for (let i = 0; i < 5; i += 1) {
      const fail = await req('/api/v1/auth/login', { method: 'POST', body: { password: `bad-${i}` } });
      assert.equal(fail.status, 401);
    }
    const locked = await req('/api/v1/auth/login', { method: 'POST', body: { password: 'admin-password-ok' } });
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers.get('retry-after')) >= 1);

    // 3. REST API needsDatasheet respects category defaultNeedsDatasheet=false & invalid categoryId returns 400
    const screwRes = await req('/api/v1/components', {
      method: 'POST',
      useAdmin: true,
      body: { name: 'M3螺钉', partNumber: 'M3x8', categoryId: 'cat-fastener' },
    });
    assert.equal(screwRes.status, 201);
    assert.equal((screwRes.data as { needsDatasheet: boolean }).needsDatasheet, false);

    const badCatCreate = await req('/api/v1/components', {
      method: 'POST',
      useAdmin: true,
      body: { name: '坏分类', partNumber: 'BAD-1', categoryId: 'does-not-exist' },
    });
    assert.equal(badCatCreate.status, 400);

    const screwId = (screwRes.data as { id: string }).id;
    const badCatPatch = await req(`/api/v1/components/${screwId}`, {
      method: 'PATCH',
      useAdmin: true,
      body: { categoryId: 'does-not-exist' },
    });
    assert.equal(badCatPatch.status, 400);

    // 4. PATCH ignores stock fields + Audit rollback of component.update preserves later stock & handles deleted category
    const tmpCatRes = await req('/api/v1/categories', {
      method: 'POST',
      useAdmin: true,
      body: { name: '临时测试分类', defaultNeedsDatasheet: true },
    });
    assert.equal(tmpCatRes.status, 201);
    const tmpCatId = (tmpCatRes.data as { id: string }).id;

    const icRes = await req('/api/v1/components', {
      method: 'POST',
      useAdmin: true,
      body: { name: '测试IC', partNumber: 'IC-100', categoryId: tmpCatId, quantity: 10, remark: '初始备注' },
    });
    assert.equal(icRes.status, 201);
    const icId = (icRes.data as { id: string }).id;

    // PATCH with rogue quantity should NOT alter quantity, only update remark
    const patchRes = await req(`/api/v1/components/${icId}`, {
      method: 'PATCH',
      useAdmin: true,
      body: { remark: '改过的备注', quantity: 999 },
    });
    assert.equal(patchRes.status, 200);
    assert.equal((patchRes.data as { quantity: number; remark: string }).quantity, 10);
    assert.equal((patchRes.data as { remark: string }).remark, '改过的备注');

    // Perform real stock adjustments: -6 then +20 => 24
    await req(`/api/v1/components/${icId}/stock`, { method: 'POST', useAdmin: true, body: { changeType: 'out', amount: 6 } });
    await req(`/api/v1/components/${icId}/stock`, { method: 'POST', useAdmin: true, body: { changeType: 'in', amount: 20 } });

    // Delete original category before rolling back component.update
    const delCat = await req(`/api/v1/categories/${tmpCatId}`, { method: 'DELETE', useAdmin: true });
    assert.equal(delCat.status, 200);

    const audits = await req(`/api/v1/audit?entityId=${icId}`, { useAdmin: true });
    const updateLog = (audits.data as { items: Array<{ id: string; action: string }> }).items.find((a) => a.action === 'component.update')!;
    assert.ok(updateLog);
    const rbUpdate = await req(`/api/v1/audit/${updateLog.id}/rollback`, { method: 'POST', useAdmin: true });
    assert.equal(rbUpdate.status, 200);

    const icAfterRb = await req(`/api/v1/components/${icId}`, { useAdmin: true });
    assert.equal((icAfterRb.data as { remark: string }).remark, '初始备注');
    assert.equal((icAfterRb.data as { quantity: number }).quantity, 24); // Later stock preserved!

    // 5. Shared deduped image survives sibling purge for audit rollback
    const compBRes = await req('/api/v1/components', {
      method: 'POST',
      useAdmin: true,
      body: { name: '共享图B', partNumber: 'SH-B' },
    });
    const compBId = (compBRes.data as { id: string }).id;

    const imgFdA = new FormData();
    imgFdA.append('file', new Blob([new Uint8Array(TINY_PNG)], { type: 'image/png' }), 'kit.png');
    const imgA = await req(`/api/v1/components/${icId}/images`, { method: 'POST', useAdmin: true, body: imgFdA });
    assert.equal(imgA.status, 201);
    const imgAId = (imgA.data as { id: string }).id;

    const imgFdB = new FormData();
    imgFdB.append('file', new Blob([new Uint8Array(TINY_PNG)], { type: 'image/png' }), 'kit.png');
    const imgB = await req(`/api/v1/components/${compBId}/images`, { method: 'POST', useAdmin: true, body: imgFdB });
    assert.equal(imgB.status, 201);

    // Delete image from A, then permanently purge B
    await req(`/api/v1/images/${imgAId}`, { method: 'DELETE', useAdmin: true });
    await req(`/api/v1/components/${compBId}`, { method: 'DELETE', useAdmin: true });
    await req(`/api/v1/trash/components/${compBId}`, { method: 'DELETE', useAdmin: true });

    // Rollback A's image.delete -> image file must STILL return 200!
    const imgAudits = await req(`/api/v1/audit?entityId=${imgAId}`, { useAdmin: true });
    const imgDelLog = (imgAudits.data as { items: Array<{ id: string; action: string }> }).items.find((a) => a.action === 'image.delete')!;
    const rbImg = await req(`/api/v1/audit/${imgDelLog.id}/rollback`, { method: 'POST', useAdmin: true });
    assert.equal(rbImg.status, 200);
    const imgFileRes = await req(`/api/v1/images/${imgAId}/file`, { useAdmin: true });
    assert.equal(imgFileRes.status, 200);
    assert.equal(imgFileRes.headers.get('content-type'), 'image/png');

    // 6. Single Primary Datasheet invariant across delete, restore, and rollback
    const dsFd1 = new FormData();
    dsFd1.append('file', new Blob([new Uint8Array(makeMinimalPdf(1))], { type: 'application/pdf' }), 'dsA.pdf');
    dsFd1.append('title', '手册A');
    const dsA = (await req(`/api/v1/components/${icId}/datasheets/upload`, { method: 'POST', useAdmin: true, body: dsFd1 })).data as { id: string; isPrimary: boolean };
    assert.equal(dsA.isPrimary, true);

    const dsFd2 = new FormData();
    dsFd2.append('file', new Blob([new Uint8Array(makeMinimalPdf(2))], { type: 'application/pdf' }), 'dsB.pdf');
    dsFd2.append('title', '手册B');
    const dsB = (await req(`/api/v1/components/${icId}/datasheets/upload`, { method: 'POST', useAdmin: true, body: dsFd2 })).data as { id: string; isPrimary: boolean };
    assert.equal(dsB.isPrimary, false);

    // Soft-delete primary A -> B becomes primary -> restore A -> ONLY ONE primary!
    await req(`/api/v1/datasheets/${dsA.id}`, { method: 'DELETE', useAdmin: true });
    await req(`/api/v1/trash/datasheets/${dsA.id}/restore`, { method: 'POST', useAdmin: true });
    const dsListAfterRestore = (await req(`/api/v1/components/${icId}/datasheets`, { useAdmin: true })).data as { items: Array<{ id: string; isPrimary: boolean }> };
    assert.equal(dsListAfterRestore.items.filter((d) => d.isPrimary).length, 1);

    // Delete B (the primary) and rollback its deletion -> STILL ONLY ONE primary!
    await req(`/api/v1/datasheets/${dsB.id}`, { method: 'DELETE', useAdmin: true });
    const dsBAudits = await req(`/api/v1/audit?entityId=${dsB.id}`, { useAdmin: true });
    const dsBDelLog = (dsBAudits.data as { items: Array<{ id: string; action: string }> }).items.find((a) => a.action === 'datasheet.delete')!;
    await req(`/api/v1/audit/${dsBDelLog.id}/rollback`, { method: 'POST', useAdmin: true });
    const dsListAfterRb = (await req(`/api/v1/components/${icId}/datasheets`, { useAdmin: true })).data as { items: Array<{ id: string; isPrimary: boolean }> };
    assert.equal(dsListAfterRb.items.filter((d) => d.isPrimary).length, 1);

    // 7. Excel whole-column hyperlink H1:H1048576 clamped cleanly without OOM/hang
    const zip = new JSZip();
    zip.file(
      '[Content_Types].xml',
      `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
    );
    zip.file(
      'xl/workbook.xml',
      `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="元器件库" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    );
    zip.file(
      'xl/_rels/workbook.xml.rels',
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    );
    zip.file(
      'xl/worksheets/sheet1.xml',
      `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>序号</t></is></c><c r="B1" t="inlineStr"><is><t>元件</t></is></c><c r="C1" t="inlineStr"><is><t>型号/规格</t></is></c></row><row r="2"><c r="A2"><v>1</v></c><c r="B2" t="inlineStr"><is><t>电容</t></is></c><c r="C2" t="inlineStr"><is><t>10uF</t></is></c></row></sheetData><hyperlinks><hyperlink ref="H1:H1048576" location="'照片大图'!A3"/></hyperlinks></worksheet>`,
    );
    const colBombBuf = await zip.generateAsync({ type: 'nodebuffer' });
    const bombFd = new FormData();
    bombFd.append('file', new Blob([new Uint8Array(colBombBuf)]), 'col-link.xlsx');
    const t0 = Date.now();
    const bombRes = await req('/api/v1/settings/excel-import/preview', { method: 'POST', useAdmin: true, body: bombFd });
    const elapsed = Date.now() - t0;
    assert.equal(bombRes.status, 200);
    assert.equal((bombRes.data as { totalRows: number }).totalRows, 1);
    assert.ok(elapsed < 1000, `Expected clamped hyperlink preview to finish quickly, took ${elapsed}ms`);

    // 8. Excel XML numeric character references (&#36148; / &#x7535;) in sheet names & cells must decode cleanly
    const entZip = new JSZip();
    entZip.file(
      '[Content_Types].xml',
      `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
    );
    entZip.file(
      'xl/workbook.xml',
      `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="&#20803;&#22120;&#20214;&#24211;" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    );
    entZip.file(
      'xl/_rels/workbook.xml.rels',
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    );
    entZip.file(
      'xl/sharedStrings.xml',
      `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="8" uniqueCount="8">
  <si><t>&#24207;&#21495;</t></si>
  <si><t>&#20803;&#20214;</t></si>
  <si><t>&#22411;&#21495;/&#35268;&#26684;</t></si>
  <si><t>&#23553;&#35013;</t></si>
  <si><t>&#25968;&#37327;</t></si>
  <si><t>&#36148;&#29255;&#x7535;&#38459;</t></si>
  <si><t>100&#937; &#177;0.1% &#65292;&#19997;&#21360; R100 &amp; &amp;#36148;</t></si>
  <si><t>${'&#36148;'.repeat(1500)}</t></si>
</sst>`,
    );
    entZip.file(
      'xl/worksheets/sheet1.xml',
      `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c></row><row r="2"><c r="A2"><v>1</v></c><c r="B2" t="s"><v>5</v></c><c r="C2" t="s"><v>6</v></c><c r="D2" t="inlineStr"><is><t>0603</t></is></c><c r="E2" t="inlineStr"><is><t>&#40784;&#20840;</t></is></c></row></sheetData></worksheet>`,
    );
    const entBuf = await entZip.generateAsync({ type: 'nodebuffer' });
    const entFd = new FormData();
    entFd.append('file', new Blob([new Uint8Array(entBuf)]), 'entities.xlsx');
    const entRes = await req('/api/v1/settings/excel-import/preview', { method: 'POST', useAdmin: true, body: entFd });
    assert.equal(entRes.status, 200);
    const entPreview = entRes.data as {
      sheetName: string;
      rows: Array<{ name: string; partNumber: string; marking: string; stockNote: string; needsDatasheet: boolean }>;
    };
    assert.equal(entPreview.sheetName, '元器件库');
    assert.equal(entPreview.rows.length, 1);
    assert.equal(entPreview.rows[0].name, '贴片电阻');
    assert.equal(entPreview.rows[0].partNumber, '100Ω ±0.1% ，丝印 R100 & &#36148;');
    assert.equal(entPreview.rows[0].marking, 'R100');
    assert.equal(entPreview.rows[0].stockNote, '齐全');
    assert.equal(entPreview.rows[0].needsDatasheet, false);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    instance.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Audit Round-2 Fixes: concurrent setup race, trust proxy isolation, trash disk GC, rollback guards, dual-stack fallback & total timeout', async () => {
  // 1. parseTrustProxy behavior
  assert.equal(parseTrustProxy(undefined), false);
  assert.equal(parseTrustProxy(''), false);
  assert.equal(parseTrustProxy('false'), false);
  assert.equal(parseTrustProxy('0'), false);
  assert.equal(parseTrustProxy(0), false);
  assert.equal(parseTrustProxy('1'), 1);
  assert.equal(parseTrustProxy('2'), 2);
  assert.equal(parseTrustProxy('true'), true);
  assert.equal(parseTrustProxy('loopback'), 'loopback');
  assert.equal(parseTrustProxy('172.16.0.0/12'), '172.16.0.0/12');

  // 2. Concurrent /api/v1/auth/setup race must allow only one winner and keep winner's session valid
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'partvault-setup-race-'));
    const instance = createApp({ dataDir: tmpDir, cookieSecure: 'auto' });
    const server = instance.app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      server.once('listening', () => resolve());
      server.once('error', reject);
    });
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      const [resA, resB] = await Promise.all([
        fetch(`${baseUrl}/api/v1/auth/setup`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
          body: JSON.stringify({ password: 'password-alpha-111' }),
        }),
        fetch(`${baseUrl}/api/v1/auth/setup`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ password: 'password-beta-222' }),
        }),
      ]);

      const statuses = [resA.status, resB.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [200, 400]);

      const winnerRes = resA.status === 200 ? resA : resB;
      const winnerPass = resA.status === 200 ? 'password-alpha-111' : 'password-beta-222';
      const loserPass = resA.status === 200 ? 'password-beta-222' : 'password-alpha-111';
      const setCookie = winnerRes.headers.get('set-cookie')!;
      assert.ok(setCookie.includes('pv_session='));
      // With default trustProxy=false, spoofed X-Forwarded-Proto must NOT mark cookie Secure
      assert.ok(!/;\s*Secure/i.test(setCookie));

      const winnerCookie = setCookie.split(';')[0];
      const compRes = await fetch(`${baseUrl}/api/v1/components`, { headers: { cookie: winnerCookie } });
      assert.equal(compRes.status, 200);

      // Winner password works; loser password rejected
      const okLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: winnerPass }),
      });
      assert.equal(okLogin.status, 200);

      const badLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: loserPass }),
      });
      assert.equal(badLogin.status, 401);

      // 3. Default trustProxy=false: forged X-Forwarded-For cannot bypass per-IP lockout
      for (let i = 0; i < 4; i += 1) {
        const fail = await fetch(`${baseUrl}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${i + 10}` },
          body: JSON.stringify({ password: `wrong-${i}` }),
        });
        assert.equal(fail.status, 401);
      }
      // 5 consecutive failures now reached on real peer IP (1 from loserPass + 4 above)
      const spoofedLocked = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.99' },
        body: JSON.stringify({ password: winnerPass }),
      });
      assert.equal(spoofedLocked.status, 429);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      instance.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // 4. Explicit trustProxy=1 respects X-Forwarded-For and X-Forwarded-Proto
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'partvault-trust-proxy-'));
    const instance = createApp({ dataDir: tmpDir, cookieSecure: 'auto', trustProxy: 1 });
    const server = instance.app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      server.once('listening', () => resolve());
      server.once('error', reject);
    });
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      const setup = await fetch(`${baseUrl}/api/v1/auth/setup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
        body: JSON.stringify({ password: 'proxy-password-123' }),
      });
      assert.equal(setup.status, 200);
      assert.ok(/;\s*Secure/i.test(setup.headers.get('set-cookie') || ''));

      for (let i = 0; i < 5; i += 1) {
        const fail = await fetch(`${baseUrl}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
          body: JSON.stringify({ password: `bad-${i}` }),
        });
        assert.equal(fail.status, 401);
      }
      const lockedSameIp = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
        body: JSON.stringify({ password: 'proxy-password-123' }),
      });
      assert.equal(lockedSameIp.status, 429);

      const okOtherIp = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.11' },
        body: JSON.stringify({ password: 'proxy-password-123' }),
      });
      assert.equal(okOtherIp.status, 200);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      instance.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // 5. Trash purge frees PDF & previously deleted image files, invalidates audit logs, and blocks stale rollbacks
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'partvault-gc-audit-'));
    const instance = createApp({ dataDir: tmpDir, cookieSecure: 'false' });
    const server = instance.app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      server.once('listening', () => resolve());
      server.once('error', reject);
    });
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    let adminCookie = '';

    async function req(pathname: string, opts: { method?: string; body?: unknown } = {}) {
      const headers: Record<string, string> = {};
      if (adminCookie) headers.cookie = adminCookie;
      let body: BodyInit | undefined;
      if (opts.body instanceof FormData) body = opts.body;
      else if (opts.body !== undefined) {
        headers['content-type'] = 'application/json';
        body = JSON.stringify(opts.body);
      }
      const res = await fetch(`${baseUrl}${pathname}`, { method: opts.method ?? 'GET', headers, body });
      const data = await res.json();
      return { status: res.status, headers: res.headers, data };
    }

    try {
      const setup = await req('/api/v1/auth/setup', { method: 'POST', body: { password: 'gc-password-123' } });
      adminCookie = setup.headers.get('set-cookie')!.split(';')[0];

      const comp = (await req('/api/v1/components', { method: 'POST', body: { name: '清理测试芯片', partNumber: 'GC-01' } })).data as { id: string };

      // Upload PDF, add & delete a note, soft-delete PDF, then purge PDF
      const pdfFd = new FormData();
      pdfFd.append('file', new Blob([new Uint8Array(makeMinimalPdf(3))], { type: 'application/pdf' }), 'gc-test.pdf');
      const ds = (await req(`/api/v1/components/${comp.id}/datasheets/upload`, { method: 'POST', body: pdfFd })).data as { id: string; sha256: string };
      assert.equal(fs.readdirSync(instance.config.datasheetsDir).length, 1);

      const note = (await req(`/api/v1/datasheets/${ds.id}/notes`, { method: 'POST', body: { pageNumber: 1, title: '测试书签' } })).data as { id: string };
      await req(`/api/v1/datasheets/notes/${note.id}`, { method: 'DELETE' });

      await req(`/api/v1/datasheets/${ds.id}`, { method: 'DELETE' });
      // Still in recycle bin -> PDF blob must remain on disk
      assert.equal(fs.readdirSync(instance.config.datasheetsDir).length, 1);

      const purgeDs = await req(`/api/v1/trash/datasheets/${ds.id}`, { method: 'DELETE' });
      assert.equal(purgeDs.status, 200);
      // After permanent delete -> PDF blob MUST be removed from disk!
      assert.equal(fs.readdirSync(instance.config.datasheetsDir).length, 0);

      // Verify datasheet.delete and datasheet_note.delete audit logs are now non-reversible and rejected on rollback
      const dsAudits = (await req(`/api/v1/audit?entityId=${ds.id}`)).data as { items: Array<{ id: string; action: string; reversible: boolean }> };
      const dsDelLog = dsAudits.items.find((a) => a.action === 'datasheet.delete')!;
      assert.equal(dsDelLog.reversible, false);
      const rbPurgedDs = await req(`/api/v1/audit/${dsDelLog.id}/rollback`, { method: 'POST' });
      assert.equal(rbPurgedDs.status, 400);

      const noteAudits = (await req(`/api/v1/audit?entityId=${note.id}`)).data as { items: Array<{ id: string; action: string; reversible: boolean }> };
      const noteDelLog = noteAudits.items.find((a) => a.action === 'datasheet_note.delete')!;
      assert.equal(noteDelLog.reversible, false);
      const rbPurgedNote = await req(`/api/v1/audit/${noteDelLog.id}/rollback`, { method: 'POST' });
      assert.equal(rbPurgedNote.status, 400);

      // Defense-in-depth: even if an old DB row still has reversible=1, rollback must fail with business error (no 200, no FK error)
      instance.db.run('UPDATE audit_logs SET reversible = 1 WHERE id IN (?, ?)', dsDelLog.id, noteDelLog.id);
      const rbForcedDs = await req(`/api/v1/audit/${dsDelLog.id}/rollback`, { method: 'POST' });
      assert.equal(rbForcedDs.status, 400);
      assert.match((rbForcedDs.data as { error: string }).error, /彻底清理/);
      const rbForcedNote = await req(`/api/v1/audit/${noteDelLog.id}/rollback`, { method: 'POST' });
      assert.equal(rbForcedNote.status, 400);
      assert.match((rbForcedNote.data as { error: string }).error, /彻底清理/);

      // Upload image, delete image before component purge, then soft-delete & purge component -> image file MUST be freed!
      const imgFd = new FormData();
      imgFd.append('file', new Blob([new Uint8Array(TINY_PNG)], { type: 'image/png' }), 'pre-del.png');
      const img = (await req(`/api/v1/components/${comp.id}/images`, { method: 'POST', body: imgFd })).data as { id: string };
      assert.equal(fs.readdirSync(instance.config.imagesDir).length, 1);

      await req(`/api/v1/images/${img.id}`, { method: 'DELETE' });
      // Image blob stays while component is alive so rollback works
      assert.equal(fs.readdirSync(instance.config.imagesDir).length, 1);

      await req(`/api/v1/components/${comp.id}`, { method: 'DELETE' });
      const purgeComp = await req(`/api/v1/trash/components/${comp.id}`, { method: 'DELETE' });
      assert.equal(purgeComp.status, 200);
      assert.equal(fs.readdirSync(instance.config.imagesDir).length, 0);

      const compAudits = (await req(`/api/v1/audit?entityId=${comp.id}`)).data as { items: Array<{ id: string; action: string; reversible: boolean }> };
      const compDelLog = compAudits.items.find((a) => a.action === 'component.delete')!;
      assert.equal(compDelLog.reversible, false);

      const imgAudits = (await req(`/api/v1/audit?entityId=${img.id}`)).data as { items: Array<{ id: string; action: string; reversible: boolean }> };
      const imgDelLog = imgAudits.items.find((a) => a.action === 'image.delete')!;
      assert.equal(imgDelLog.reversible, false);

      // Defense-in-depth on purged component & image.delete
      instance.db.run('UPDATE audit_logs SET reversible = 1 WHERE id IN (?, ?)', compDelLog.id, imgDelLog.id);
      const rbForcedComp = await req(`/api/v1/audit/${compDelLog.id}/rollback`, { method: 'POST' });
      assert.equal(rbForcedComp.status, 400);
      assert.match((rbForcedComp.data as { error: string }).error, /彻底清理/);
      const rbForcedImg = await req(`/api/v1/audit/${imgDelLog.id}/rollback`, { method: 'POST' });
      assert.equal(rbForcedImg.status, 400);
      assert.match((rbForcedImg.data as { error: string }).error, /彻底清理/);

      // Also verify rolling back image.create frees the orphan image blob on disk
      const comp2 = (await req('/api/v1/components', { method: 'POST', body: { name: '图片回滚测试', partNumber: 'GC-02' } })).data as { id: string };
      const imgFd2 = new FormData();
      imgFd2.append('file', new Blob([new Uint8Array(TINY_PNG)], { type: 'image/png' }), 'rb-create.png');
      const img2 = (await req(`/api/v1/components/${comp2.id}/images`, { method: 'POST', body: imgFd2 })).data as { id: string };
      assert.equal(fs.readdirSync(instance.config.imagesDir).length, 1);
      const img2Audits = (await req(`/api/v1/audit?entityId=${img2.id}`)).data as { items: Array<{ id: string; action: string }> };
      const img2CreateLog = img2Audits.items.find((a) => a.action === 'image.create')!;
      const rbImg2 = await req(`/api/v1/audit/${img2CreateLog.id}/rollback`, { method: 'POST' });
      assert.equal(rbImg2.status, 200);
      assert.equal(fs.readdirSync(instance.config.imagesDir).length, 0);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      instance.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // 6. Dual-stack fallback (unreachable IPv6 ::1 -> reachable IPv4 127.0.0.1) & hard total timeout (slow-drip + slow redirects)
  {
    const ipv4Server = http.createServer((req, res) => {
      if (req.url === '/ok.pdf') {
        res.writeHead(200, { 'Content-Type': 'application/pdf' });
        res.end(makeMinimalPdf(1));
        return;
      }
      if (req.url === '/slow-drip') {
        res.writeHead(200, { 'Content-Type': 'application/pdf' });
        let count = 0;
        const iv = setInterval(() => {
          if (res.destroyed || count >= 20) {
            clearInterval(iv);
            if (!res.destroyed) res.end();
            return;
          }
          res.write(Buffer.from('A'));
          count += 1;
        }, 80);
        res.on('close', () => clearInterval(iv));
        return;
      }
      if (req.url?.startsWith('/slow-redir')) {
        const hop = Number(req.url.split('?hop=')[1] ?? '0');
        setTimeout(() => {
          if (res.destroyed) return;
          if (hop < 4) {
            res.writeHead(302, { Location: `/slow-redir?hop=${hop + 1}` });
            res.end();
          } else {
            res.writeHead(200, { 'Content-Type': 'application/pdf' });
            res.end(makeMinimalPdf(1));
          }
        }, 160);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => ipv4Server.listen(0, '127.0.0.1', resolve));
    const port = (ipv4Server.address() as AddressInfo).port;
    try {
      // Dual-stack fallback: addresses[0] is IPv6 ::1 (not listening), addresses[1] is IPv4 127.0.0.1 (listening)
      const fallbackRes = await singlePinnedRequest(
        new URL(`http://dualstack.example:${port}/ok.pdf`),
        [
          { address: '::1', family: 6 },
          { address: '127.0.0.1', family: 4 },
        ],
        1024 * 1024,
        3000,
      );
      assert.ok(fallbackRes.buffer.toString('latin1').startsWith('%PDF-'));

      // Dual-stack all-addresses-unreachable AggregateError must preserve diagnostic error details (not empty message)
      await assert.rejects(
        () =>
          singlePinnedRequest(
            new URL('http://dualstack.example:1/ok.pdf'),
            [
              { address: '::1', family: 6 },
              { address: '127.0.0.1', family: 4 },
            ],
            1024 * 1024,
            3000,
          ),
        /远程拉取失败: .+/,
      );

      // Slow-drip response must be aborted by hard deadline (NOT reset by 80ms chunks)
      const tDrip = Date.now();
      await assert.rejects(
        () =>
          safeFetchBuffer(`http://127.0.0.1:${port}/slow-drip`, {
            maxBytes: 1024 * 1024,
            timeoutMs: 350,
            allowUnsafeLocalForTests: true,
          }),
        /下载超时/,
      );
      const dripElapsed = Date.now() - tDrip;
      assert.ok(dripElapsed < 1000, `Expected slow-drip abort near 350ms, took ${dripElapsed}ms`);

      // Multi-hop slow redirects share single total timeout budget
      const tRedir = Date.now();
      await assert.rejects(
        () =>
          safeFetchBuffer(`http://127.0.0.1:${port}/slow-redir?hop=0`, {
            maxBytes: 1024 * 1024,
            timeoutMs: 350,
            allowUnsafeLocalForTests: true,
          }),
        /下载超时/,
      );
      const redirElapsed = Date.now() - tRedir;
      assert.ok(redirElapsed < 1000, `Expected multi-hop timeout near 350ms, took ${redirElapsed}ms`);
    } finally {
      ipv4Server.closeAllConnections?.();
      await new Promise<void>((resolve) => ipv4Server.close(() => resolve()));
    }
  }
});
