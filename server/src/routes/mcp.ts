import { Router } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { DOC_TYPES, IMAGE_KINDS, NOTE_COLORS } from '@partvault/shared';
import type { AuthActor, AuthService } from '../services/auth.js';
import type { CategoryService } from '../services/categories.js';
import type { ComponentService } from '../services/components.js';
import type { DatasheetService } from '../services/datasheets.js';
import type { ImageService } from '../services/images.js';

export interface McpDeps {
  auth: AuthService;
  categories: CategoryService;
  components: ComponentService;
  datasheets: DatasheetService;
  images: ImageService;
}

function okJson(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errText(message: string) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
  };
}

function requireWrite(actor: AuthActor): string | null {
  if (actor.permission !== 'read_write') {
    return '当前智能体密钥为只读权限（read），无法执行写入操作。请在系统设置页创建读写权限密钥。';
  }
  return null;
}

function buildMcpServer(deps: McpDeps, actor: AuthActor): McpServer {
  const server = new McpServer({
    name: 'partvault',
    version: '1.0.0',
  });

  server.tool(
    'get_inventory_summary',
    '获取当前账号元件库概览统计（总元件数、低库存预警数、缺官方数据手册数、待核实数、手册数、图片数）。',
    {},
    async () => okJson(deps.components.getSummary(actor.userId)),
  );

  server.tool(
    'list_categories',
    '列出当前账号的全部元器件与机械结构件分类树（含默认参数模板与是否需要数据手册标志）。',
    {},
    async () => okJson({ items: deps.categories.list(actor.userId) }),
  );

  server.tool(
    'search_components',
    '在当前账号数据范围内，按关键词（型号、名称、厂商、丝印、封装、库位、参数、标签）、分类、低库存、缺数据手册或待确认状态搜索元件。',
    {
      q: z.string().optional().describe('搜索关键词，支持空格分词（如 "0603 10uF" 或丝印 "A19T"）'),
      categoryId: z.string().optional().describe('分类 ID（自动包含子分类）'),
      packageType: z.string().optional().describe('封装精确匹配（如 SOT-23、0603、QFN-48）'),
      location: z.string().optional().describe('库位标签精确匹配'),
      lowStockOnly: z.boolean().optional().describe('仅看低库存预警元件'),
      missingDatasheetOnly: z.boolean().optional().describe('仅看需要数据手册但尚未入库手册的元件'),
      needsVerificationOnly: z.boolean().optional().describe('仅看标记为待确认的元件'),
      specKey: z.string().optional().describe('按规格参数键筛选（如 耐压、容值）'),
      specValue: z.string().optional().describe('按规格参数值模糊筛选'),
      limit: z.number().int().min(1).max(200).optional().default(50),
      offset: z.number().int().min(0).optional().default(0),
    },
    async (args) => okJson(deps.components.list(actor.userId, args)),
  );

  server.tool(
    'get_component',
    '获取当前账号单个元件完整详情，包括全部规格参数、已关联数据手册列表、照片/订单截图列表以及近期出入库流水。',
    {
      componentId: z.string().min(1).describe('元件 ID'),
    },
    async ({ componentId }) => {
      const detail = deps.components.getDetail(actor.userId, componentId);
      if (!detail) return errText('未找到该元件（可能不存在或已在回收站中）');
      return okJson(detail);
    },
  );

  server.tool(
    'list_missing_datasheets',
    '列出当前账号所有标记需要数据手册（needsDatasheet=true）但当前尚未收集任何官方 PDF 数据手册的元件，便于智能体批量检索并补充官方手册。',
    {
      limit: z.number().int().min(1).max(200).optional().default(100),
    },
    async ({ limit }) => {
      const res = deps.components.list(actor.userId, { missingDatasheetOnly: true, limit });
      return okJson(res);
    },
  );

  server.tool(
    'create_component',
    '在当前账号下新建一个元器件或结构件记录。所有变更将自动记录操作审计日志，可在网页端一键回滚。',
    {
      name: z.string().min(1).describe('元件类型/名称，如 LDO 稳压芯片、单片机、贴片电容'),
      partNumber: z.string().min(1).describe('型号或核心规格，如 XC6206P332MR、STM32F071CBU6'),
      manufacturer: z.string().optional().describe('制造商/原厂，如 STMicroelectronics、Texas Instruments、WCH'),
      marking: z.string().optional().describe('芯片表面丝印代码，如 A19T、1AM、B3A'),
      categoryId: z.string().nullable().optional().describe('分类 ID（可先通过 list_categories 查询）'),
      packageType: z.string().optional().describe('封装，如 SOT-23、QFN-48、0603、TO-92 直插'),
      description: z.string().optional().describe('简短功能描述'),
      specs: z.record(z.string(), z.string()).optional().describe('结构化键值规格参数对象，如 {"输出电压":"3.3V","最大电流":"300mA"}'),
      tags: z.array(z.string()).optional().describe('标签数组'),
      quantity: z.number().int().min(0).nullable().optional().describe('库存数量；若为无具体数字的如“齐全”可传 null'),
      quantityUnit: z.string().optional().describe('数量单位，默认 个，可选 条/套/包/盒/盘'),
      stockNote: z.string().optional().describe('特殊数量说明，如 齐全、每色10共40'),
      minStock: z.number().int().min(0).nullable().optional().describe('低库存预警阈值'),
      location: z.string().optional().describe('单个库位标签，如 A-03、防潮箱1层'),
      remark: z.string().optional().describe('备注信息'),
      needsDatasheet: z.boolean().optional().describe('是否需要官方数据手册（结构件/紧固件传 false）'),
      needsVerification: z.boolean().optional().describe('是否待核实确认'),
    },
    async (args) => {
      const denied = requireWrite(actor);
      if (denied) return errText(denied);
      try {
        return okJson(deps.components.create(args, actor));
      } catch (err) {
        return errText(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    'update_component',
    '更新现有元件的字段、规格参数、厂商、丝印、库位、预警阈值或核实状态。',
    {
      componentId: z.string().min(1).describe('元件 ID'),
      name: z.string().min(1).optional(),
      partNumber: z.string().min(1).optional(),
      manufacturer: z.string().optional(),
      marking: z.string().optional(),
      categoryId: z.string().nullable().optional(),
      packageType: z.string().optional(),
      description: z.string().optional(),
      specs: z.record(z.string(), z.string()).optional().describe('完整的键值规格参数对象'),
      tags: z.array(z.string()).optional(),
      minStock: z.number().int().min(0).nullable().optional(),
      location: z.string().optional(),
      remark: z.string().optional(),
      needsDatasheet: z.boolean().optional(),
      needsVerification: z.boolean().optional(),
    },
    async ({ componentId, ...patch }) => {
      const denied = requireWrite(actor);
      if (denied) return errText(denied);
      try {
        return okJson(deps.components.update(componentId, patch, actor));
      } catch (err) {
        return errText(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    'adjust_stock',
    '对元件执行入库（in）、出库（out）或盘点校准（set），自动记录库存流水与审计日志。',
    {
      componentId: z.string().min(1).describe('元件 ID'),
      changeType: z.enum(['in', 'out', 'set']).describe('in=增加库存, out=扣减库存, set=直接设为指定数量'),
      amount: z.number().int().min(0).nullable().optional().describe('变动数量（in/out 必填 >0；set 可填 >=0 或 null）'),
      quantityUnit: z.string().optional().describe('可选更新单位'),
      stockNote: z.string().optional().describe('可选更新特殊库存说明（如 齐全）'),
      reason: z.string().optional().describe('变动原因，如 焊接测试板领用、新采购入库'),
    },
    async ({ componentId, ...input }) => {
      const denied = requireWrite(actor);
      if (denied) return errText(denied);
      try {
        return okJson(deps.components.adjustStock(componentId, input, actor));
      } catch (err) {
        return errText(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    'delete_component',
    '将当前账号的元件移入软删除回收站（不会永久删除，可在网页回收站恢复或彻底清理）。',
    {
      componentId: z.string().min(1).describe('元件 ID'),
    },
    async ({ componentId }) => {
      const denied = requireWrite(actor);
      if (denied) return errText(denied);
      try {
        deps.components.softDelete(componentId, actor);
        return okJson({ ok: true, message: '元件已移入回收站' });
      } catch (err) {
        return errText(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    'fetch_datasheet_from_url',
    '让服务器直接从官方 PDF URL 下载、校验真实 PDF 并关联到指定元件。请优先提供原厂官网直链（如 ti.com、st.com、espressif.com、wch.cn 等），避免搬运广告站。若原厂官网拦截服务器 IP 导致拉取失败，请改用本地下载后调用 HTTP 接口 POST /api/v1/components/:id/datasheets/upload 上传文件。',
    {
      componentId: z.string().min(1).describe('目标元件 ID'),
      url: z.string().url().describe('官方 PDF 直接下载链接'),
      title: z.string().optional().describe('手册显示标题，如 STM32F071x8/xB Datasheet'),
      docType: z.enum(DOC_TYPES).optional().default('datasheet').describe('文档类型：datasheet / reference_manual / errata / app_note / other'),
      version: z.string().optional().default('').describe('手册版本号或修订号，如 Rev 6、v1.8'),
      isPrimary: z.boolean().optional().describe('是否设为主数据手册'),
    },
    async (args) => {
      const denied = requireWrite(actor);
      if (denied) return errText(denied);
      try {
        const ds = await deps.datasheets.fetchFromUrl(args, actor);
        return okJson(ds);
      } catch (err) {
        return errText(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    'update_datasheet',
    '更新已入库数据手册的标题、文档类型、版本号、主手册标记或官方来源链接。',
    {
      datasheetId: z.string().min(1).describe('数据手册 ID'),
      title: z.string().min(1).optional(),
      docType: z.enum(DOC_TYPES).optional(),
      version: z.string().optional(),
      isPrimary: z.boolean().optional(),
      sourceUrl: z.string().url().nullable().optional(),
    },
    async ({ datasheetId, ...patch }) => {
      const denied = requireWrite(actor);
      if (denied) return errText(denied);
      try {
        return okJson(deps.datasheets.update(datasheetId, patch, actor));
      } catch (err) {
        return errText(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    'delete_datasheet',
    '将数据手册移入回收站（软删除，不会永久删除文件）。',
    {
      datasheetId: z.string().min(1).describe('数据手册 ID'),
    },
    async ({ datasheetId }) => {
      const denied = requireWrite(actor);
      if (denied) return errText(denied);
      try {
        deps.datasheets.softDelete(datasheetId, actor);
        return okJson({ ok: true, message: '数据手册已移入回收站' });
      } catch (err) {
        return errText(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    'list_datasheet_notes',
    '查看当前账号某份数据手册的所有页码书签与阅读笔记。',
    {
      datasheetId: z.string().min(1).describe('数据手册 ID'),
    },
    async ({ datasheetId }) => okJson({ items: deps.datasheets.listNotes(actor.userId, datasheetId) }),
  );

  server.tool(
    'add_datasheet_note',
    '为数据手册添加页码书签或阅读笔记（例如标记引脚定义页、典型应用电路页、注意事项）。用户点击书签可直接跳到对应页码。',
    {
      datasheetId: z.string().min(1).describe('数据手册 ID'),
      pageNumber: z.number().int().min(1).nullable().optional().describe('页码（1 开始）；传 null 表示整份手册的通用笔记'),
      title: z.string().min(1).describe('书签标题，如 引脚定义 Pinout、典型应用电路'),
      content: z.string().optional().default('').describe('笔记正文内容'),
      color: z.enum(NOTE_COLORS).optional().default('blue').describe('标签颜色：blue / amber / emerald / rose / slate'),
    },
    async ({ datasheetId, ...input }) => {
      const denied = requireWrite(actor);
      if (denied) return errText(denied);
      try {
        return okJson(deps.datasheets.createNote(datasheetId, input, actor));
      } catch (err) {
        return errText(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    'update_datasheet_note',
    '修改数据手册的某条书签或阅读笔记。',
    {
      noteId: z.string().min(1).describe('书签/笔记 ID'),
      pageNumber: z.number().int().min(1).nullable().optional(),
      title: z.string().min(1).optional(),
      content: z.string().optional(),
      color: z.enum(NOTE_COLORS).optional(),
    },
    async ({ noteId, ...patch }) => {
      const denied = requireWrite(actor);
      if (denied) return errText(denied);
      try {
        return okJson(deps.datasheets.updateNote(noteId, patch, actor));
      } catch (err) {
        return errText(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    'delete_datasheet_note',
    '删除数据手册的某条书签或笔记（可在审计日志中回滚）。',
    {
      noteId: z.string().min(1).describe('书签/笔记 ID'),
    },
    async ({ noteId }) => {
      const denied = requireWrite(actor);
      if (denied) return errText(denied);
      try {
        deps.datasheets.deleteNote(noteId, actor);
        return okJson({ ok: true });
      } catch (err) {
        return errText(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    'fetch_image_from_url',
    '让服务器从图片 URL 拉取并关联实物照、引脚图或封装图到指定元件（本地图片可通过 HTTP POST /api/v1/components/:id/images 上传）。',
    {
      componentId: z.string().min(1).describe('元件 ID'),
      url: z.string().url().describe('图片链接'),
      kind: z.enum(IMAGE_KINDS).optional().default('photo').describe('图片类型：photo / label / order_screenshot / pinout / other'),
      caption: z.string().optional().default('').describe('图片说明'),
    },
    async (args) => {
      const denied = requireWrite(actor);
      if (denied) return errText(denied);
      try {
        return okJson(await deps.images.fetchFromUrl(args, actor));
      } catch (err) {
        return errText(err instanceof Error ? err.message : String(err));
      }
    },
  );

  return server;
}

export function createMcpRouter(deps: McpDeps): Router {
  const router = Router();

  router.post('/', deps.auth.requireAuth(), async (req, res) => {
    const server = buildMcpServer(deps, req.actor!);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    res.on('close', () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: err instanceof Error ? err.message : 'MCP internal error' },
          id: null,
        });
      }
    }
  });

  router.get('/', deps.auth.requireAuth(), (_req, res) => {
    res.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed: stateless Streamable HTTP MCP accepts POST requests.' },
      id: null,
    });
  });

  router.delete('/', deps.auth.requireAuth(), (_req, res) => {
    res.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed: stateless Streamable HTTP MCP does not maintain sessions.' },
      id: null,
    });
  });

  return router;
}
