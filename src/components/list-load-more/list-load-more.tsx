import { useEffect, useRef } from 'react';
import { Loader2 } from 'lucide-react';
import type { PagedList } from '@/hooks/use-paged-list';
import { MENU_PAGE_SIZE } from '@/lib/paging';

/** 最近的纵向滚动容器；列表在页面里滚动时返回 null（以视口为准）。 */
function scrollParent(node: HTMLElement): HTMLElement | null {
  for (let el = node.parentElement; el; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el);
    if (overflowY === 'auto' || overflowY === 'scroll') return el;
  }
  return null;
}

/**
 * 滚动分页的底部哨兵，全站列表共用：滚到列表底部就自动显示下一页，不需要点击。
 * 观察最近的滚动容器。紧凑菜单滚动到哨兵再加载，避免打开即请求第二页；长列表提前 120px。
 */
export function ListLoadMore({ list }: { list: Pick<PagedList<unknown>, 'list' | 'pagination' | 'loading' | 'loadingMore' | 'loadMore'> & { hasMore?: boolean } }) {
  const shown = list.list.length, { total, pageSize } = list.pagination;
  const busy = list.loading || list.loadingMore;
  const sentinel = useRef<HTMLDivElement>(null);
  const loadMore = useRef(list.loadMore);
  loadMore.current = list.loadMore;
  const pending = shown < total;
  const blocked = pending && list.hasMore === false;

  useEffect(() => {
    const node = sentinel.current;
    if (!node || !pending || busy || blocked) return;
    let fired = false;
    const observer = new IntersectionObserver(entries => {
      if (fired || !entries.some(entry => entry.isIntersecting)) return;
      fired = true;
      loadMore.current();
    }, { root: scrollParent(node), rootMargin: pageSize === MENU_PAGE_SIZE ? '0px' : '0px 0px 120px 0px' });
    observer.observe(node);
    return () => { fired = true; observer.disconnect(); };
  }, [shown, total, pending, busy, blocked, pageSize, list.pagination.page]);

  if (blocked || (total <= pageSize && !pending)) return null;
  return <div ref={sentinel} className={'list-load-more' + (pending ? '' : ' is-done')} role="status" aria-live="polite">
    {pending ? <><Loader2 className="animate-spin" />正在加载更多…</> : <>已加载全部 {total} 条</>}
  </div>;
}
