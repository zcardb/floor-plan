import { Plus } from 'lucide-react';
import { FurnitureShape } from '@/components/furniture-shape/furniture-shape';
import { ListLoadMore } from '@/components/list-load-more/list-load-more';
import { FloorSwatch } from '@/components/material-swatch/floor-swatch';
import { openingIcon } from '@/components/material-swatch/opening-icon';
import { usePagedList } from '@/hooks/use-paged-list';
import { customFloorMaterial } from '@/lib/floor-plan/floor-materials';
import type { CustomFloor, LibraryItem, OpeningKind } from '@/lib/floor-plan/types';
import { MENU_PAGE_SIZE } from '@/lib/paging';
import './account-material-list.css';

type Preview = { floor: CustomFloor } | { color: string } | { kind: OpeningKind } | { furniture: LibraryItem };
type Item = { key: string; name: string; meta: string; pick: () => void } & Preview;
export type MaterialGroup = { title: string; items: Item[] };

function Thumbnail({ item }: { item: Item }) {
  if ('floor' in item) return <FloorSwatch material={customFloorMaterial(item.floor)} />;
  if ('color' in item) return <span className="account-material-chip" style={{ background: item.color }} aria-hidden />;
  if ('kind' in item) {
    const Icon = openingIcon(item.kind);
    return <span className="account-material-chip" aria-hidden><Icon size={18} /></span>;
  }
  const f = item.furniture;
  return f.imageUrl
    ? <img src={f.imageUrl} crossOrigin="anonymous" alt={f.name} />
    : <svg viewBox={`${-f.w / 2 - 100} ${-f.d / 2 - 100} ${f.w + 200} ${f.d + 200}`}><FurnitureShape f={f} /></svg>;
}

/** 材料与家具共用弹窗滚动区，先按条目分页，再恢复分组，避免多处哨兵同时补页。 */
export function AccountMaterialList({ groups }: { groups: MaterialGroup[] }) {
  const pages = usePagedList({
    key: 'account-import', remote: null, pageSize: MENU_PAGE_SIZE,
    local: groups.flatMap(group => group.items.map(item => ({ group, item }))),
  });
  const visible = new Map<MaterialGroup, Item[]>();
  for (const { group, item } of pages.list) {
    if (!visible.has(group)) visible.set(group, []);
    visible.get(group)!.push(item);
  }
  if (!pages.list.length) return null;
  return (
    <div className="account-import-list">
      {Array.from(visible, ([group, items]) => (
        <section key={group.title} aria-label={group.title}>
          <p className="muted-note">{group.items.length} 款 · {group.title}</p>
          <div className={'furniture' in items[0] ? 'account-furniture-list' : 'account-floor-list'}>
            {items.map(item => (
              <button key={item.key} type="button" onClick={item.pick}>
                <Thumbnail item={item} />
                <span>{item.name}<small>{item.meta}</small></span><Plus size={14} />
              </button>
            ))}
          </div>
        </section>
      ))}
      <ListLoadMore list={pages} />
    </div>
  );
}
