import { useState } from 'react';
import { useAsyncAction } from '@/hooks/use-async-action';
import { notify } from '@/lib/notify';
import { trackProjectCreated } from '@/lib/analytics/events';
import { createProject } from '@/lib/floor-plan/templates';
import { type DxfSource, parseDesignFile } from '@/features/dxf-import';
import type { Design } from '@/lib/floor-plan/types';
import type { useProjects } from './use-projects';

/**
 * 导入图纸的流程状态。
 * 本应用导出的 DXF 自带方案数据，直接建项目；外部 CAD 图纸先放进 drawing，等识别确认弹窗确认后再建。
 */
export function useProjectImport(projects: Pick<ReturnType<typeof useProjects>, 'create'>, opened: () => void) {
  const [drawing, setDrawing] = useState<{ source: DxfSource; name: string } | null>(null);
  const importDesign = async (design: Design, name: string) => {
    const project = { ...createProject(design.template, name), state: design };
    if (!(await projects.create(project, true))) return false;
    trackProjectCreated({ method: 'import', template: design.template });
    notify.success('已导入方案「' + project.name + '」');
    opened();
    return true;
  };
  const file = useAsyncAction(async (selected: File) => {
    try {
      const imported = await parseDesignFile(selected);
      if (imported.kind === 'dxf') setDrawing({ source: imported.source, name: imported.name });
      else {
        const name = /\.json$/i.test(selected.name) ? imported.name.slice(0, 93) + ' · 恢复副本' : imported.name;
        await importDesign(imported.design, name);
      }
    } catch (error) {
      notify.fail('导入失败：' + (error instanceof Error ? error.message : '文件无法读取'));
    }
  });
  const confirm = useAsyncAction(async (design: Design, name: string) => {
    if (await importDesign(design, name)) setDrawing(null);
  });
  return {
    /** 等待识别确认的外部图纸；非空时要显示识别确认弹窗。 */
    drawing,
    closeDrawing: () => setDrawing(null),
    reading: file.pending,
    saving: confirm.pending,
    importFile: (selected: File) => void file.run(selected),
    confirmDrawing: (design: Design, name: string) => void confirm.run(design, name),
  };
}
