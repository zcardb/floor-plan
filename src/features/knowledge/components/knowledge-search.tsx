import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { LoadError } from "@/components/cms/load-error";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useAccountLibrary } from "@/features/account-library";
import { useAsyncAction } from "@/hooks/use-async-action";
import type { AccountCostSettings } from "@/lib/floor-plan/cost-defaults";
import { blankDesign } from "@/lib/floor-plan/templates";
import { errorMessage } from "@/lib/notify";
import { retrieveKnowledge } from "../api/retrieve";
import type { KnowledgeHit } from "../types";

const sources = { knowledge: "个人知识", furniture: "家具", material: "材料", style: "装修风格", budget: "预算" };

export function KnowledgeMatches({ hits }: { hits: KnowledgeHit[] }) {
  if (!hits.length) return <p className="knowledge-empty-hits">未找到相关资料</p>;
  return <ol className="knowledge-matches" aria-label="检索结果">
    {hits.map(hit => <li key={hit.source + ":" + hit.id}>
      <h3>{hit.title}<span>{sources[hit.source]}</span></h3>
      <p>{hit.snippet}</p>
    </li>)}
  </ol>;
}

/** 只在打开检索测试时加载账号库，不把任何真实项目的户型带入测试。 */
export function KnowledgeSearch({ defaults, costsError, onClose }: { defaults: AccountCostSettings; costsError?: string; onClose: () => void }) {
  const library = useAccountLibrary();
  const { load } = library;
  useEffect(() => { void load(); }, [load]);
  const [question, setQuestion] = useState("");
  const [hits, setHits] = useState<KnowledgeHit[] | null>(null);
  const [error, setError] = useState("");
  const search = useAsyncAction(async () => {
    const query = question.trim();
    if (!query || library.loading) return;
    setError("");
    setHits(null);
    try {
      setHits(await retrieveKnowledge(query, { design: blankDesign(), library, defaults, catalogOnly: true }));
    } catch (cause) {
      setError(errorMessage(cause, "检索失败，请稍后重试"));
    }
  });

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="knowledge-dialog knowledge-search-dialog">
        <DialogHeader>
          <DialogTitle>检索测试</DialogTitle>
          <DialogDescription>仅检索账号资料和内置目录，不调用模型，不含具体项目。</DialogDescription>
        </DialogHeader>
        <form onSubmit={event => { event.preventDefault(); void search.run(); }}>
          <Textarea value={question} aria-label="检索问题" rows={3} maxLength={2000} disabled={search.pending}
            placeholder="例如：客厅沙发有哪些尺寸和价格？"
            onChange={event => { setQuestion(event.target.value); setHits(null); setError(""); }} />
          <Button type="submit" loading={library.loading || search.pending} disabled={!question.trim()}>
            {!library.loading && !search.pending && <Search />}检索
          </Button>
        </form>
        {library.error && <LoadError title="账号资料读取失败" message={library.error} retrying={library.loading} onRetry={() => { setHits(null); void load(); }} />}
        {costsError && <p className="knowledge-problem" role="alert">账号价格暂不可用，检索结果可能不含最新价格。</p>}
        {error && <p className="knowledge-problem" role="alert">{error}</p>}
        {hits && <KnowledgeMatches hits={hits} />}
      </DialogContent>
    </Dialog>
  );
}
