import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { projectPage, type ProjectSummary, useProjects } from '@/features/projects';
import type { PageSource } from '@/lib/paging';
import { useAccountCosts } from '@/contexts/account-costs/use-account-costs';
import type { HomeRequest } from './creation-home';
import { beginProjectChat, seedDraft, transferGuestDraft } from '@/features/clover-agent';
import { AccountCostSaveContext, CostDefaultsContext } from '@/contexts/account-costs/cost-defaults-context';
import { useStudioRoute } from '../hooks/use-studio-route';
import { blankDesign, createProject } from '@/lib/floor-plan/templates';
import type { Project } from '@/lib/floor-plan/types';
import { isBuiltinId } from '@/lib/floor-plan/template-presets';
import { EDITOR_PATH, PROJECTS_PATH, cmsPath, stylePath } from '../routes';
import { notify } from '@/lib/notify';
import { trackProjectCreated } from '@/lib/analytics/events';
import { AuthDialog } from '@/features/account';
import { ManagementLoading } from '@/components/cms/management-loading';
/** 工作台「切换项目」菜单用的云端项目列表：只要名称与时间，不带缩略图。 */
const menuProjects:PageSource<ProjectSummary>=request=>projectPage(request,{thumbnails:false});
const loadWorkbench = () => import('@/features/editor').then(m => ({ default: m.Workbench }));
const Workbench = lazy(loadWorkbench);
const CreationHome = lazy(() => import('./creation-home'));
const AccountCMS=lazy(()=>import('../account-cms/account-cms').then(m=>({default:m.AccountCMS})));
// 所有页面级路由共用这一个实例：会话、自动保存和当前项目都挂在 useProjects 上，换地址不能把它卸载。
const StudioPage=()=>{
  const projects=useProjects(),costs=useAccountCosts(projects.session?.user.id);
  const [authOpen,setAuthOpenState]=useState(false),[authMounted,setAuthMounted]=useState(false),[authIntent,setAuthIntent]=useState<'cloud'|null>(null),[cmsDirty,setCmsDirty]=useState(false);
  const route=useStudioRoute(projects,cmsDirty),view=route.view,goToActive=route.goToActive;
  // 登录弹窗第一次打开后才挂载，之后保持挂载以保留关闭动画。
  const setAuthOpen=(open:boolean)=>{if(open)setAuthMounted(true);setAuthOpenState(open);};
  const pendingCloud=useRef<Project|null>(null),guestSave=useRef(projects.saveGuestToCloud);
  const [transfer, setTransfer] = useState<{ project: Project; owner: string } | null>(null);
  const [chatSetup, setChatSetup] = useState<{
    owner: string; projectId: string; options: Pick<HomeRequest, 'assistant' | 'knowledgeEnabled'>;
  }>();
  guestSave.current=projects.saveGuestToCloud;
  const owner=projects.session?.user.id;
  useEffect(() => {
    if (chatSetup && (chatSetup.owner !== owner || chatSetup.projectId !== projects.active?.id)) setChatSetup(undefined);
  }, [chatSetup, owner, projects.active?.id]);
  // 打开 / 新建 / 复制成功后把地址切到该项目；游客只有一份本机草稿，始终停在首页。
  const entered=(ok:boolean)=>{if(ok&&owner)goToActive();return ok;};
  const manage=async()=>{if(await projects.save())route.goTo(PROJECTS_PATH);};
  // 工作台里删掉正在编辑的项目后，回到项目管理，而不是落到别的方案上。
  // 复制当前项目并进入副本：内置模板走「用模板新建」，自己的项目走复制。
  const duplicateProject=async(row:ProjectSummary)=>{
    if(!row.builtin&&!isBuiltinId(row.id))return entered(await projects.duplicate(row));
    const name=row.name+' · 副本',template=row.templateId??'reference',ok=await projects.create(createProject(template,name),true);
    if(ok){trackProjectCreated({method:'manual',template});notify.success('已复制为「'+name+'」');}
    return entered(ok);
  };
  const login=()=>{pendingCloud.current=null;setAuthIntent(null);setAuthOpen(true);};
  const cloudSave=async()=>{
    const source=projects.current();
    if(!source || source.builtin)return false;
    if(owner && projects.status.kind==='conflict')return entered(await projects.saveAsCopy());
    if(!(await projects.save()) || projects.current()?.id!==source.id)return false;
    if(owner){
      notify.success(source.cloud?'已保存到云端':'已保存到本机');
      return true;
    }
    // 登录会重置 active，保存当前游客选中的模板快照，不能转存默认户型。
    pendingCloud.current=source;
    setAuthIntent('cloud');
    setAuthOpen(true);
    return false;
  };
  const current = projects.current;
  useEffect(()=>{
    if(!owner || !transfer)return;
    setTransfer(null);
    if (owner !== transfer.owner) return;
    const from = transfer.project;
    void guestSave.current(from).then(ok=>{
      const project = current();
      if (!ok || !project?.cloud) return;
      transferGuestDraft(from.id, owner, project.id);
      goToActive();
    });
  },[owner,goToActive,current,transfer]);
  const loading=(label:string)=><div className="studio-restoring"><ManagementLoading heading label={label} /></div>;
  if(!projects.ready)return loading('恢复工作室');
  const workbench=view.kind==='guest'||route.projectReady;
  const home = () => route.goTo('/');
  return <CostDefaultsContext.Provider value={owner ? costs.settings : {}}>
    <AccountCostSaveContext.Provider value={owner ? costs.save : null}>
      <Suspense fallback={loading('加载内容')}>
        {view.kind === 'home' ? (
          <CreationHome owner={owner} login={login} guest={() => route.goTo(EDITOR_PATH)}
            manage={() => void manage()} openProject={async row => entered(await projects.open(row))}
            start={async ({ text, files, model, assistant, knowledgeEnabled, signal }) => {
              if (!owner) return false;
              void loadWorkbench().catch(() => undefined);
              // Only the local geometry and the project insert precede navigation. The
              // editor owns the files, socket, inference and all follow-up turns.
              let design = blankDesign();
              if (text && !files.length) {
                try {
                  const { loadQuickPlan } = await import('@/features/ai-design');
                  design = (await loadQuickPlan()).quickPlan(text).design;
                } catch { /* A missing local example must not block model generation. */ }
              }
              design.templateId = design.templateId === 'quick-plan' ? 'draft-local' : 'draft-empty';
              const name = text.replace(/\s+/g, ' ').trim().slice(0, 36) || '图纸设计';
              if (signal.aborted || !await projects.create(createProject('blank', name, undefined, design), true)) return false;
              const project = current();
              if (!project?.cloud || signal.aborted) return false;
              beginProjectChat(owner, project.id, project.state, { model, files, text, draft: true });
              setChatSetup({ owner, projectId: project.id, options: { assistant, knowledgeEnabled } });
              goToActive();
              return true;
            }}
            create={async (draft, history, options) => {
              if (!owner) return false;
              const project = createProject(draft.design.templateId, draft.name, undefined, draft.design);
              if (!await projects.create(project, true)) return false;
              const current = projects.current();
              if (!current?.cloud) return false;
              setChatSetup({ owner, projectId: current.id, options });
              seedDraft(current.id, history);
              beginProjectChat(owner, current.id, current.state, {
                model: options.model, text: options.followup, unsent: options.unsent, draft: false,
              });
              goToActive();
              return true;
            }} />
        ) : view.kind === 'cms' ? (
          <AccountCMS key={owner} projects={projects} costs={costs} tab={view.tab} styleId={view.styleId}
            onHome={home} onTab={tab => route.goTo(cmsPath(tab))} onStyle={id => route.goTo(id ? stylePath(id) : cmsPath('styles'))}
            onDirty={setCmsDirty} pendingLeave={route.pendingLeave} opened={goToActive} />
        ) : !workbench ? loading(view.kind === 'project' ? '打开项目' : '恢复工作室') : projects.active ? (
          <Workbench key={(owner || 'guest') + projects.active.id} project={projects.active}
            initialChat={chatSetup && chatSetup.owner === owner && chatSetup.projectId === projects.active.id
              ? chatSetup.options : undefined}
            projectNavigation={{
              cloudProjects: owner ? menuProjects : undefined, localProjects: owner ? [...projects.guests, ...projects.builtins] : projects.builtins,
              onOpen: async row => entered(await projects.open(row)),
              onCreateProject: owner ? async project => entered(await projects.create(project, true)) : undefined,
              onDuplicate: owner ? duplicateProject : undefined,
            }}
            createFromTemplate={async id => {
              const ok = await projects.create(createProject(id), true);
              if (ok) trackProjectCreated({ method: 'manual', template: id });
              return entered(ok);
            }}
            update={projects.update} status={projects.status} ownerId={owner} loggedIn={!!owner} defaults={owner ? costs.settings : undefined}
            email={projects.session?.user.email} projects={owner ? () => void manage() : home} login={login}
            logout={() => void projects.signOut()} loggingOut={projects.signingOut} cloudSave={cloudSave} guestEdits={projects.guestEdits} />
        ) : null}
      </Suspense>
      {authMounted && <Suspense fallback={null}><AuthDialog open={authOpen} intent={authIntent}
        onAuthenticated={id => {
          if (pendingCloud.current) setTransfer({ owner: id, project: pendingCloud.current });
        }}
        onOpenChange={v => {
          setAuthOpen(v);
          if (!v) { pendingCloud.current = null; setAuthIntent(null); }
        }} /></Suspense>}
    </AccountCostSaveContext.Provider>
  </CostDefaultsContext.Provider>;
};
export default StudioPage;
