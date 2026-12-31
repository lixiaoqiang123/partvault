import crypto from 'node:crypto';
import type { AppDatabase } from './connection.js';

interface SeedCategory {
  id: string;
  name: string;
  parentId: string | null;
  defaultNeedsDatasheet: boolean;
  specTemplate: string[];
  sortOrder: number;
}

export const DEFAULT_CATEGORIES: SeedCategory[] = [
  // 1. 电子芯片与 IC
  { id: 'cat-ic', name: '电子芯片 / IC', parentId: null, defaultNeedsDatasheet: true, specTemplate: ['供电电压', '工作温度'], sortOrder: 10 },
  { id: 'cat-mcu', name: '单片机 / MCU / SoC', parentId: 'cat-ic', defaultNeedsDatasheet: true, specTemplate: ['内核', '主频', 'Flash', 'RAM', '供电电压', '通信接口'], sortOrder: 11 },
  { id: 'cat-power', name: '电源管理 (LDO / DC-DC / 充电)', parentId: 'cat-ic', defaultNeedsDatasheet: true, specTemplate: ['输入电压', '输出电压', '最大电流', '静态电流'], sortOrder: 12 },
  { id: 'cat-analog', name: '运放 / 比较器 / 模拟开关', parentId: 'cat-ic', defaultNeedsDatasheet: true, specTemplate: ['通道数', '供电电压', '增益带宽', '轨到轨'], sortOrder: 13 },
  { id: 'cat-interface', name: '接口 / 通信 / 驱动芯片', parentId: 'cat-ic', defaultNeedsDatasheet: true, specTemplate: ['接口/功能', '供电电压', '驱动能力'], sortOrder: 14 },
  { id: 'cat-sensor', name: '传感器 / 磁编码器', parentId: 'cat-ic', defaultNeedsDatasheet: true, specTemplate: ['检测类型', '输出接口', '供电电压', '量程/分辨率'], sortOrder: 15 },

  // 2. 分立半导体与光电
  { id: 'cat-discrete', name: '分立半导体与光电', parentId: null, defaultNeedsDatasheet: true, specTemplate: [], sortOrder: 20 },
  { id: 'cat-transistor', name: 'MOSFET / 三极管', parentId: 'cat-discrete', defaultNeedsDatasheet: true, specTemplate: ['沟道/极性', '耐压', '最大电流', 'Rds(on)/hFE'], sortOrder: 21 },
  { id: 'cat-diode', name: '二极管 / 肖特基 / TVS', parentId: 'cat-discrete', defaultNeedsDatasheet: true, specTemplate: ['类型', '反向耐压', '最大电流', '正向压降/钳位'], sortOrder: 22 },
  { id: 'cat-opto', name: 'LED / 显示屏 / 蜂鸣器', parentId: 'cat-discrete', defaultNeedsDatasheet: true, specTemplate: ['颜色/尺寸', '驱动/接口', '工作电压'], sortOrder: 23 },

  // 3. 阻容感与无源器件
  { id: 'cat-passive', name: '阻容感与无源器件', parentId: null, defaultNeedsDatasheet: false, specTemplate: [], sortOrder: 30 },
  { id: 'cat-resistor', name: '电阻 / 热敏电阻 NTC', parentId: 'cat-passive', defaultNeedsDatasheet: false, specTemplate: ['阻值', '精度', '功率', '温漂/B值'], sortOrder: 31 },
  { id: 'cat-capacitor', name: '电容 (贴片 / 电解 / 瓷片)', parentId: 'cat-passive', defaultNeedsDatasheet: false, specTemplate: ['容值', '耐压', '精度', '介质/温度'], sortOrder: 32 },
  { id: 'cat-inductor', name: '电感 / 磁珠', parentId: 'cat-passive', defaultNeedsDatasheet: false, specTemplate: ['感值/阻抗', '额定电流', '直流电阻'], sortOrder: 33 },
  { id: 'cat-crystal-fuse', name: '晶振 / 保险丝', parentId: 'cat-passive', defaultNeedsDatasheet: true, specTemplate: ['频率/熔断电流', '耐压/负载电容', '精度'], sortOrder: 34 },

  // 4. 连接器与开关
  { id: 'cat-conn-sw', name: '连接器与开关', parentId: null, defaultNeedsDatasheet: true, specTemplate: [], sortOrder: 40 },
  { id: 'cat-connector', name: 'USB / HDMI / FPC / 排针排母', parentId: 'cat-conn-sw', defaultNeedsDatasheet: true, specTemplate: ['引脚数 Pin', '间距 Pitch', '安装方式', '方向'], sortOrder: 41 },
  { id: 'cat-switch', name: '开关 / 轻触按键', parentId: 'cat-conn-sw', defaultNeedsDatasheet: false, specTemplate: ['类型', '档位/脚数', '额定电流/电压', '外形尺寸'], sortOrder: 42 },

  // 5. 机械结构与紧固件
  { id: 'cat-mech', name: '机械结构与紧固件', parentId: null, defaultNeedsDatasheet: false, specTemplate: [], sortOrder: 50 },
  { id: 'cat-fastener', name: '螺钉 / 自攻钉 / 螺母', parentId: 'cat-mech', defaultNeedsDatasheet: false, specTemplate: ['规格', '长度', '头型', '材质/表面'], sortOrder: 51 },
  { id: 'cat-spring-gear', name: '弹簧 / 齿轮 / 蜗杆', parentId: 'cat-mech', defaultNeedsDatasheet: false, specTemplate: ['材质', '线径/模数', '外径/齿数', '长度/孔径'], sortOrder: 52 },
  { id: 'cat-pin-magnet', name: '圆柱销 / 钢珠 / 磁铁', parentId: 'cat-mech', defaultNeedsDatasheet: false, specTemplate: ['材质/牌号', '直径', '长度/厚度', '充磁方向'], sortOrder: 53 },
  { id: 'cat-mech-other', name: '探针 / 硅胶塞 / 其他结构件', parentId: 'cat-mech', defaultNeedsDatasheet: false, specTemplate: ['尺寸', '材质', '用途'], sortOrder: 54 },
];

const DEFAULT_OFFICIAL_DOMAINS: Array<{ domain: string; label: string; tier: 'official' | 'distributor' }> = [
  // International Semiconductor Manufacturers
  { domain: 'ti.com', label: 'Texas Instruments (TI)', tier: 'official' },
  { domain: 'st.com', label: 'STMicroelectronics', tier: 'official' },
  { domain: 'analog.com', label: 'Analog Devices (ADI)', tier: 'official' },
  { domain: 'nxp.com', label: 'NXP Semiconductors', tier: 'official' },
  { domain: 'microchip.com', label: 'Microchip Technology', tier: 'official' },
  { domain: 'infineon.com', label: 'Infineon Technologies', tier: 'official' },
  { domain: 'onsemi.com', label: 'onsemi', tier: 'official' },
  { domain: 'renesas.com', label: 'Renesas Electronics', tier: 'official' },
  { domain: 'rohm.com', label: 'ROHM Semiconductor', tier: 'official' },
  { domain: 'nexperia.com', label: 'Nexperia', tier: 'official' },
  { domain: 'diodes.com', label: 'Diodes Incorporated', tier: 'official' },
  { domain: 'vishay.com', label: 'Vishay Intertechnology', tier: 'official' },
  { domain: 'torexsemi.com', label: 'Torex Semiconductor', tier: 'official' },
  { domain: 'monolithicpower.com', label: 'Monolithic Power Systems (MPS)', tier: 'official' },
  { domain: 'aosmd.com', label: 'Alpha & Omega Semiconductor (AOS)', tier: 'official' },
  { domain: 'ams-osram.com', label: 'ams OSRAM', tier: 'official' },
  { domain: 'bosch-sensortec.com', label: 'Bosch Sensortec', tier: 'official' },
  { domain: 'sensirion.com', label: 'Sensirion', tier: 'official' },
  { domain: 'richtek.com', label: 'Richtek', tier: 'official' },
  { domain: 'holtek.com.tw', label: 'Holtek 合泰', tier: 'official' },
  { domain: 'silabs.com', label: 'Silicon Labs', tier: 'official' },
  { domain: 'nordicsemi.com', label: 'Nordic Semiconductor', tier: 'official' },
  { domain: 'toshiba.semicon-storage.com', label: 'Toshiba', tier: 'official' },
  { domain: 'skyworksinc.com', label: 'Skyworks', tier: 'official' },
  { domain: 'qorvo.com', label: 'Qorvo', tier: 'official' },
  { domain: 'littelfuse.com', label: 'Littelfuse', tier: 'official' },
  { domain: 'bourns.com', label: 'Bourns', tier: 'official' },
  // Passives & Connectors
  { domain: 'murata.com', label: 'Murata 村田', tier: 'official' },
  { domain: 'tdk.com', label: 'TDK', tier: 'official' },
  { domain: 'yageo.com', label: 'YAGEO 国巨', tier: 'official' },
  { domain: 'samsungsem.com', label: 'Samsung Electro-Mechanics', tier: 'official' },
  { domain: 'kemet.com', label: 'KEMET', tier: 'official' },
  { domain: 'kyocera-avx.com', label: 'KYOCERA AVX', tier: 'official' },
  { domain: 'taiyo-yuden.com', label: 'Taiyo Yuden', tier: 'official' },
  { domain: 'panasonic.com', label: 'Panasonic', tier: 'official' },
  { domain: 'omron.com', label: 'OMRON 欧姆龙', tier: 'official' },
  { domain: 'alpsalpine.com', label: 'Alps Alpine', tier: 'official' },
  { domain: 'jst-mfg.com', label: 'JST', tier: 'official' },
  { domain: 'molex.com', label: 'Molex', tier: 'official' },
  { domain: 'te.com', label: 'TE Connectivity', tier: 'official' },
  { domain: 'amphenol.com', label: 'Amphenol', tier: 'official' },
  { domain: 'hirose.com', label: 'Hirose HRS', tier: 'official' },
  { domain: 'we-online.com', label: 'Wurth Elektronik', tier: 'official' },
  // Domestic Chinese Semiconductor & Component Manufacturers
  { domain: 'espressif.com', label: 'Espressif 乐鑫科技', tier: 'official' },
  { domain: 'wch.cn', label: 'WCH 沁恒微电子', tier: 'official' },
  { domain: 'wch-ic.com', label: 'WCH 沁恒微电子 (EN)', tier: 'official' },
  { domain: 'gigadevice.com', label: 'GigaDevice 兆易创新', tier: 'official' },
  { domain: 'gd32mcu.com', label: 'GD32 兆易创新', tier: 'official' },
  { domain: 'stcai.com', label: 'STC 宏晶科技', tier: 'official' },
  { domain: 'stcmcudata.com', label: 'STC 宏晶资料库', tier: 'official' },
  { domain: '3peak.com', label: '3PEAK 思瑞浦', tier: 'official' },
  { domain: 'sg-micro.com', label: 'SGMICRO 圣邦微', tier: 'official' },
  { domain: 'silergy.com', label: 'Silergy 矽力杰', tier: 'official' },
  { domain: 'awinic.com', label: 'Awinic 艾为电子', tier: 'official' },
  { domain: 'southchip.com', label: 'Southchip 南芯科技', tier: 'official' },
  { domain: 'nationstech.com', label: 'Nationstech 国民技术', tier: 'official' },
  { domain: 'chipsea.com', label: 'Chipsea 芯海科技', tier: 'official' },
  { domain: 'gainsil.com', label: 'Gainsil 聚洵半导体', tier: 'official' },
  { domain: 'run-ic.com', label: 'RUNIC 润石科技', tier: 'official' },
  { domain: 'sunlordinc.com', label: 'Sunlord 顺络电子', tier: 'official' },
  { domain: 'world-semi.com', label: 'Worldsemi 世芯 (WS2812B)', tier: 'official' },
  { domain: 'tpower-ic.com', label: 'TPOWER 拓品微', tier: 'official' },
  { domain: 'cj-elec.com', label: 'JSCJ 长晶科技', tier: 'official' },
  { domain: 'yj-components.com', label: 'Yangjie 扬杰科技', tier: 'official' },
  { domain: 'at-ic.com', label: 'AT-IC 爱特电子', tier: 'official' },
  { domain: 'xlsemi.com', label: 'XLSemi 芯龙半导体', tier: 'official' },
  // Trusted Distributors
  { domain: 'lcsc.com', label: 'LCSC 立创商城 (国际)', tier: 'distributor' },
  { domain: 'szlcsc.com', label: '立创商城 (国内)', tier: 'distributor' },
  { domain: 'digikey.com', label: 'DigiKey', tier: 'distributor' },
  { domain: 'digikey.cn', label: 'DigiKey 中国', tier: 'distributor' },
  { domain: 'mouser.com', label: 'Mouser 贸泽', tier: 'distributor' },
  { domain: 'mouser.cn', label: 'Mouser 贸泽中国', tier: 'distributor' },
  { domain: 'farnell.com', label: 'Farnell', tier: 'distributor' },
  { domain: 'element14.com', label: 'element14', tier: 'distributor' },
  { domain: 'rs-online.com', label: 'RS Components', tier: 'distributor' },
  { domain: 'arrow.com', label: 'Arrow Electronics', tier: 'distributor' },
  { domain: 'avnet.com', label: 'Avnet', tier: 'distributor' },
  { domain: 'tme.eu', label: 'TME', tier: 'distributor' },
];

export function seedUserDefaults(db: AppDatabase, userId: string, useLegacyIds = false): void {
  const now = new Date().toISOString();
  const catCount = db.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM categories WHERE user_id = ?', userId)?.cnt ?? 0;
  if (catCount === 0) {
    db.transaction(() => {
      const idMap = new Map<string, string>();
      for (const cat of DEFAULT_CATEGORIES) {
        const nextId = useLegacyIds ? cat.id : `cat-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
        idMap.set(cat.id, nextId);
      }
      for (const cat of DEFAULT_CATEGORIES) {
        const actualId = idMap.get(cat.id)!;
        const actualParentId = cat.parentId ? (idMap.get(cat.parentId) ?? null) : null;
        db.run(
          `INSERT INTO categories (id, user_id, seed_key, name, parent_id, default_needs_datasheet, spec_template_json, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          actualId,
          userId,
          cat.id,
          cat.name,
          actualParentId,
          cat.defaultNeedsDatasheet ? 1 : 0,
          JSON.stringify(cat.specTemplate),
          cat.sortOrder,
          now,
          now,
        );
      }
    });
  }

  const domCount = db.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM official_domains WHERE user_id = ?', userId)?.cnt ?? 0;
  if (domCount === 0) {
    db.transaction(() => {
      for (const dom of DEFAULT_OFFICIAL_DOMAINS) {
        db.run(
          `INSERT OR IGNORE INTO official_domains (id, user_id, domain, label, tier, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          `dom-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
          userId,
          dom.domain.toLowerCase(),
          dom.label,
          dom.tier,
          now,
        );
      }
    });
  }
}

export function seedDefaults(_db: AppDatabase): void {
  // Per-user defaults are seeded via seedUserDefaults(db, userId) when each account is created.
}
