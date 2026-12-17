import { describe, expect, it } from 'vitest';
import { blankDesign } from '@/lib/floor-plan/templates';
import { IMPORT_ACCEPT, parseDesignFile } from '../model/design-import';

const backup = (data: unknown) => ({
  name: '房间.JSON',
  size: 512,
  text: async () => '\uFEFF' + JSON.stringify(data),
});

describe('JSON 备份恢复', () => {
  it('同一个入口支持 DXF 与 JSON，保留设计数据，不读取原项目身份和权限', async () => {
    expect(IMPORT_ACCEPT.split(',')).toEqual(expect.arrayContaining(['.dxf', '.json']));
    const design = blankDesign();
    const restored = await parseDesignFile(backup({
      id: 'existing', owner_id: 'other', cloud: true, system: true, revision: 36,
      name: '  书房  ', state: design,
    }));
    expect(restored).toEqual({ kind: 'design', name: '书房', design });
  });

  it('不能用未知版本、只有家具列表或无效状态伪装成完整备份', async () => {
    for (const value of [{ furniture: [] }, { ...blankDesign(), version: 3 }, { ...blankDesign(), state: null }, { ...blankDesign(), width: -1 }]) {
      await expect(parseDesignFile(backup(value))).rejects.toThrow();
    }
  });
});
