import { Suspense,useCallback,useState } from 'react';
import { FolderOpen,Armchair,Bot,BookOpen,Palette,SquarePen } from 'lucide-react';
import { CmsLayout, CmsSidebar, type CmsModule } from './cms-layout';
import { AssistantManager } from '@/features/ai-design';
import { StyleManager } from '@/features/decor-styles';
import { ProjectManager, type useProjects } from '@/features/projects';
import type { useAccountCosts } from '@/contexts/account-costs/use-account-costs';
import { KnowledgeManager } from '@/features/knowledge';
import { AccountFurnitureLibrary } from '@/features/account-library';
import { AlertDialog,AlertDialogContent,AlertDialogHeader,AlertDialogTitle,AlertDialogDescription,AlertDialogFooter,AlertDialogCancel,AlertDialogAction } from '@/components/ui/alert-dialog';
import type { PendingLeave } from '../hooks/use-studio-route';
import { ManagementLoading } from '@/components/cms/management-loading';
const SIDEBAR_KEY='cms-sidebar-collapsed';
const MODULES:CmsModule[]=[{id:'home',name:'开始设计',icon:SquarePen},{id:'projects',name:'项目管理',icon:FolderOpen},{id:'furniture',name:'家具管理',icon:Armchair},{id:'styles',name:'风格管理',icon:Palette},{id:'knowledge',name:'知识库',icon:BookOpen},{id:'assistants',name:'小助手',icon:Bot}];
/** 侧边栏当前项来自路由（tab），切换时只通知上层改地址；未保存确认框同时服务「退出登录」和被拦下的跳转。 */
export function AccountCMS({projects,costs,opened,tab,styleId,onHome,onTab,onStyle,onDirty,pendingLeave=null}:{projects:ReturnType<typeof useProjects>;costs:ReturnType<typeof useAccountCosts>;opened:()=>void;onHome:()=>void;tab:string;/** 风格管理里打开的风格（地址 /styles/:id）。 */styleId?:string;onTab:(tab:string)=>void;/** 打开风格详情；null 回到风格列表。 */onStyle?:(id:string|null)=>void;onDirty?:(dirty:boolean)=>void;pendingLeave?:PendingLeave|null}){
  const [dirty,setDirtyState]=useState(false),[leaving,setLeaving]=useState<string|null>(null);
  // 侧栏收起为图标栏（仅桌面端生效），选择记在本机。
  const [collapsed,setCollapsed]=useState(()=>{try{return localStorage.getItem(SIDEBAR_KEY)==='1';}catch{return false;}});
  const toggleSidebar=()=>setCollapsed(c=>{try{localStorage.setItem(SIDEBAR_KEY,c?'0':'1');}catch{/* 存储不可用时只在本次会话生效 */}return !c;});
  const setDirty=useCallback((next:boolean)=>{setDirtyState(next);onDirty?.(next);},[onDirty]);
  // 换页面的未保存拦截交给路由守卫（浏览器后退也走那里）；退出登录不改地址，在这里拦。
  const navigate=(next:string)=>{if(next===tab||costs.saving)return;if(next==='home'){onHome();return;}if(next!=='logout'){onTab(next);return;}if(dirty){setLeaving(next);return;}void projects.signOut();};
  const cancelLeave=()=>{setLeaving(null);pendingLeave?.reset();};
  const confirmLeave=()=>{setDirty(false);if(leaving==='logout')void projects.signOut();pendingLeave?.proceed();setLeaving(null);};
  const owner=projects.session?.user.id;
  return <CmsLayout collapsed={collapsed} sidebar={<CmsSidebar collapsed={collapsed} onToggle={toggleSidebar} modules={MODULES} active={tab} onSelect={navigate} email={projects.session?.user.email??''} loggingOut={projects.signingOut} onLogout={()=>navigate('logout')}/>} after={<>
    <AlertDialog open={!!leaving||!!pendingLeave} onOpenChange={v=>{if(!v)cancelLeave();}}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{tab==='knowledge'?'知识尚未保存':tab==='styles'?'风格修改尚未保存':'账号单价尚未保存'}</AlertDialogTitle><AlertDialogDescription>{tab==='knowledge'?'离开将丢弃这条知识未保存的修改。':tab==='styles'?'继续编辑可保留修改；离开将丢弃这套风格未保存的调整，已套用它的方案不受影响。':'继续编辑可保留草稿；离开将丢弃未保存的账号调价，已有项目数据不变。'}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>继续编辑</AlertDialogCancel><AlertDialogAction onClick={confirmLeave}>放弃更改并离开</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </>}>
    {/* 各管理页按需下载：下载期间侧栏保持可用，内容区显示与页面同版式的骨架。 */}
    <Suspense fallback={<ManagementLoading heading variant={tab==='projects'?'projects':(tab==='assistants'||tab==='knowledge')?'cards':'library'} label="加载内容"/>}>
    {tab==='assistants'?<AssistantManager key={owner}/>
      :tab==='knowledge'?<KnowledgeManager key={owner} onSource={navigate} onDirty={setDirty} defaults={costs.settings} costsLoading={costs.loading} costsError={costs.error}/>
      :tab==='styles'?<StyleManager key={owner} styleId={styleId} onOpen={id=>onStyle?.(id)} onDirty={setDirty}/>
      :tab==='projects'?<ProjectManager projects={projects} opened={opened}/>
      :<AccountFurnitureLibrary key={owner} ownerKey={owner!} costsLoading={costs.loading} defaults={costs.settings} saveDefaults={costs.save} saving={costs.saving} saveError={costs.error} onDirty={setDirty}/>}
    </Suspense>
  </CmsLayout>;
}
