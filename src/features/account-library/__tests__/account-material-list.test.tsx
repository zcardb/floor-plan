import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AccountMaterialList, type MaterialGroup } from '../components/account-material-list';

const furniture = (count: number): MaterialGroup => ({
  title: '账号家具',
  items: Array.from({ length: count }, (_, i) => ({
    key: String(i), name: `家具 ${i + 1} 号`, meta: '客厅', pick: vi.fn(),
    furniture: {
      name: `椅子 ${i + 1}`, imageUrl: '/chair.png', type: 'chair',
      w: 450, d: 450, category: '客厅', color: '#333333',
    },
  })),
});
const materials: MaterialGroup[] = [
  { title: '账号地面', items: [{
    key: 'f', name: '水磨石', meta: '未定价', pick: vi.fn(),
    floor: { key: 'f', name: '水磨石', pattern: 'seamless', color: '#ffffff', price: null },
  }] },
  { title: '账号墙面', items: [{ key: 'w', name: '乳胶漆', meta: '未定价', color: '#ffffff', pick: vi.fn() }] },
  { title: '账号门窗', items: [{ key: 'o', name: '推拉窗', meta: '未定价', kind: 'window', pick: vi.fn() }] },
];

describe('账号家具库导入', () => {
  it('合并不同分组的条目凑满 10 款，一处哨兵，分组计数仍为全量', () => {
    const html = renderToStaticMarkup(<AccountMaterialList groups={[...materials, furniture(15)]} />);
    expect(html.match(/<button /g)).toHaveLength(10);
    expect(html).toMatch(/水磨石[\s\S]*乳胶漆[\s\S]*推拉窗[\s\S]*15 款 · 账号家具[\s\S]*家具 7 号/);
    expect(html).not.toContain('家具 8 号');
    expect(html.match(/class="list-load-more/g)).toHaveLength(1);
  });

  it('家具独占第一页时不渲染后续分组和缩略图', () => {
    const html = renderToStaticMarkup(<AccountMaterialList groups={[furniture(11), ...materials]} />);
    expect(html.match(/<img /g)).toHaveLength(10);
    expect(html).not.toContain('账号地面');
    expect(html).not.toContain('家具 11 号');
  });

  it('刚好一页不渲染哨兵；没有数据时不显示空分组', () => {
    const html = renderToStaticMarkup(<AccountMaterialList groups={[...materials, furniture(7)]} />);
    expect(html.match(/<button /g)).toHaveLength(10);
    expect(html).not.toContain('list-load-more');
    expect(renderToStaticMarkup(<AccountMaterialList groups={[furniture(0)]} />)).toBe('');
  });
});
