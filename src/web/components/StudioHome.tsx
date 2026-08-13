import type { Workspace } from "./AppShell";

type StudioHomeProps = { onOpen: (workspace: Workspace) => void };

export function StudioHome({ onOpen }: StudioHomeProps) {
  return <section className="studio-home" aria-labelledby="studio-home-title">
    <div className="home-heading"><p className="kicker">CHANGYI · DIGITAL IMAGING DESK</p><h1 id="studio-home-title">今天，想从哪里开始？</h1><p>为家具图像生产准备的专注工作台。选择一个工坊，继续当前批次。</p></div>
    <div className="feature-grid">
      <article className="feature-card feature-card--sofa"><div className="feature-art" aria-hidden="true"><span className="sofa-shape" /></div><div className="feature-copy"><span className="feature-index">01 / SCENE SERIES</span><h2>场景批量工坊</h2><p>以一张主产品为中心，批量替换场景中的沙发，并生成正面与多角度系列图。</p><ul><li>本地清单预检</li><li>批量五步生产</li><li>分组结果管理</li></ul><button type="button" onClick={() => onOpen("sofa")}>进入场景工坊 <span aria-hidden="true">→</span></button></div></article>
      <article className="feature-card feature-card--image"><div className="feature-art feature-art--image" aria-hidden="true"><span className="frame-shape" /></div><div className="feature-copy"><span className="feature-index">02 / SINGLE IMAGE</span><h2>Image 生图工作室</h2><p>从文字和参考图出发，快速完成单张家具视觉的构思、生成与版本迭代。</p><ul><li>提示词创作</li><li>参考图引导</li><li>清晰版本对照</li></ul><button type="button" onClick={() => onOpen("image")}>进入生图工作室 <span aria-hidden="true">→</span></button></div></article>
    </div>
  </section>;
}
