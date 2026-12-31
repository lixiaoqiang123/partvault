---
name: partvault-component-manager
description: Manage electronic & mechanical components, inventory stock, photos, and official PDF datasheets on a self-hosted PartVault server via MCP or REST API. Use when searching/updating component inventory, checking missing datasheets, hunting official manufacturer datasheets on the web and uploading them into PartVault, or adding pinout/application bookmarks to datasheets.
---

# PartVault 智能体操作与官方数据手册收集规范

你正在操作用户的自建元件管理系统 **PartVault**。你持有的 `pv_xxx` 密钥严格绑定对应用户账号，所有查询与写入均仅在所属账号的数据空间内隔离生效；所有写入动作都会记录完整审计日志（可在网页端一键回滚），删除操作仅进入该账号的软删除回收站。

## 1. 连接方式

### 方式 A：远程 MCP（首选）
在你的 MCP 客户端配置 Streamable HTTP 服务：
```json
{
  "mcpServers": {
    "partvault": {
      "url": "https://<你的服务器地址>/mcp",
      "headers": {
        "Authorization": "Bearer <你在设置页生成的 pv_xxx 智能体密钥>"
      }
    }
  }
}
```

### 方式 B：REST API（支持所有带 curl/fetch 的智能体，也是上传本地 PDF/图片文件的通道）
- Base URL: `https://<你的服务器地址>/api/v1`
- Header: `Authorization: Bearer <pv_xxx>`

常用接口：
- `GET /components?q=...&missingDatasheetOnly=true&lowStockOnly=true`
- `GET /components/:id`
- `POST /components` / `PATCH /components/:id` / `DELETE /components/:id`
- `POST /components/:id/stock` (`{ "changeType": "in" | "out" | "set", "amount": 5, "reason": "..." }`)
- `POST /components/:id/datasheets/fetch-url` (`{ "url": "...", "docType": "datasheet", "version": "Rev 6" }`)
- `POST /components/:id/datasheets/upload` (`multipart/form-data`: `file`, `title`, `docType`, `version`, `sourceUrl`, `isPrimary`)
- `POST /components/:id/images` (`multipart/form-data`: `file`, `kind`, `caption`)
- `POST /datasheets/:id/notes` (`{ "pageNumber": 14, "title": "引脚定义", "content": "...", "color": "blue" }`)

---

## 2. 收集「官方数据手册」标准作业流程（SOP）

当用户让你收集单个元件或批量补充库中缺手册元件的官方数据手册时，**必须严格按以下顺序执行**：

1. **先查清元件信息**
   - 调用 `list_missing_datasheets` 或 `search_components` / `get_component`，获取准确的型号（`partNumber`）、制造商（`manufacturer`）、封装（`packageType`）与丝印（`marking`）。
   - 如果 `needsVerification=true`（例如按丝印推定的芯片），核实丝印与封装是否与原厂手册中的 Top Marking 表一致；确认无误后可同步更新 `manufacturer`、`specs` 和备注。

2. **优先搜索原厂官方 PDF（严禁广告搬运站）**
   - **第一优先级（原厂官网）**：直接搜索芯片原厂官网的官方 PDF（如 `ti.com`、`st.com`、`analog.com`、`nxp.com`、`microchip.com`、`infineon.com`、`onsemi.com`、`espressif.com`、`wch.cn`、`gigadevice.com`、`torexsemi.com`、`aosmd.com`、`3peak.com`、`sg-micro.com`、`silergy.com`、`gainsil.com`、`world-semi.com`、`stcai.com` 等）。
   - **第二优先级（可信授权分销商托管的原厂原版 PDF）**：仅在原厂官网需要登录或链接失效时，采用立创商城（`szlcsc.com` / `lcsc.com`）、DigiKey（`digikey.com`）、Mouser（`mouser.com`）托管的原厂无篡改 PDF。
   - **严格规避**：禁止使用带第三方广告水印的搬运聚合站（如 `alldatasheet`、`datasheetcatalog`、`datasheetspdf`、个人网盘、不知名博客附件）作为官方数据手册。

3. **入库双通道策略（高效 + 防官网反爬）**
   - **通道 1（首选零流量直拉）**：找到官方 PDF 直链后，调用 MCP 工具 `fetch_datasheet_from_url`，填入 `componentId`、`url`、`title`、`docType`（主手册填 `datasheet`，参考手册填 `reference_manual`，勘误表填 `errata`）和 `version`（如 `Rev 6`、`v1.4`）。
   - **通道 2（原厂拦截服务器 IP 时的兜底）**：如果 `fetch_datasheet_from_url` 返回 403 / 超时 / “返回了 HTML 网页”，请在你本地通过浏览器或网络环境将真实 PDF 下载到本地临时文件，校验非空且以 `%PDF-` 开头后，调用 HTTP 上传接口直接上传二进制文件，并务必带上原始官方 `sourceUrl` 以便服务端标记「原厂官网」信任徽章：
     ```bash
     curl -X POST "https://<服务器>/api/v1/components/<componentId>/datasheets/upload" \
       -H "Authorization: Bearer <pv_xxx>" \
       -F "file=@/tmp/STM32F071CBU6.pdf" \
       -F "title=STM32F071x8/xB Official Datasheet" \
       -F "docType=datasheet" \
       -F "version=DS10009 Rev 6" \
       -F "sourceUrl=https://www.st.com/resource/en/datasheet/stm32f071cb.pdf" \
       -F "isPrimary=true"
     ```

4. **顺手补全关键参数与常用页码书签（高价值增值）**
   - 拿到官方手册后，可顺手调用 `update_component` 补全 `manufacturer` 与核心结构化参数 `specs`（如供电电压、输出电流、导通电阻、封装热阻等），不要覆盖用户已填的库位和备注。
   - 如果你读取了手册目录，推荐用 `add_datasheet_note` 为用户添加 2–4 个高频书签（例如：`引脚定义 Pinout`、`极限参数 Absolute Maximum Ratings`、`典型应用电路 Typical Application`、`封装尺寸 Package Outline`），用户在网页阅读器里点击即可直达对应页码。

## 3. 库存操作原则
- 领用扣减库存用 `adjust_stock(changeType="out")`，采购补充用 `adjust_stock(changeType="in")`，并写清 `reason`。
- 对于类似“0603 贴片电阻全阻值（齐全）”这类 `quantity=null` 且 `stockNote="齐全"` 的元件，除非用户明确要求，不要把 `quantity` 误改成 `0`。
- 永远不要猜测不存在的库存变动；不确定型号时将 `needsVerification` 设为 `true` 并在 `remark` 中写明依据。
