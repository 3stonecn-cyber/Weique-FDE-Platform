// 二期模块占位页：AgentFlow 构建（建设中）、提示词版本管理（规划中）
import React from 'react';

export function BuildPage(props: { onGo: (hash: string) => void }) {
  return (
    <div className="pf-placeholder">
      <section className="pf-ph-hero">
        <span className="pf-ph-pill">COMING SOON · 二期</span>
        <h1>AgentFlow 构建 · 模块建设中</h1>
        <p>
          用自然语言描述业务需求，自动生成可运行的 AgentFlow 工作流：
          全程可干预、全链路留痕，并在发布前完成静态强校验与自动验证。
        </p>
      </section>

      <div className="pf-ph-grid">
        <div className="pf-ph-card">
          <h3>一条流水线 · 七个步骤</h3>
          <div className="pf-ph-step"><span className="pf-ph-no">1</span><div><b>需求输入</b><p>自然语言描述 / 需求模板</p></div></div>
          <div className="pf-ph-step"><span className="pf-ph-no">2</span><div><b>结构化需求确认</b><p>应用类型、输入输出、步骤、人机交互点，可人工修正</p></div></div>
          <div className="pf-ph-step"><span className="pf-ph-no">3</span><div><b>节点图预览</b><p>IR 中间表示可视化，明确每步输入来源与输出字段</p></div></div>
          <div className="pf-ph-step"><span className="pf-ph-no">4</span><div><b>静态强校验</b><p>变量引用、分支句柄、outputParams 一致性等 14 项坑清单</p></div></div>
          <div className="pf-ph-step"><span className="pf-ph-no">5</span><div><b>生成与发布</b><p>先存草稿，确认后创建应用 + 写 DSL + 发布</p></div></div>
          <div className="pf-ph-step"><span className="pf-ph-no">6</span><div><b>自动验证</b><p>debug 跑全流程，人工节点用默认值自动 resume</p></div></div>
          <div className="pf-ph-step"><span className="pf-ph-no">7</span><div><b>结果报告</b><p>验证结论 + 工作流 id/版本 + 关键节点输出样例</p></div></div>
        </div>
        <div className="pf-ph-card">
          <h3>已就绪的工程底座</h3>
          <div className="pf-ph-step"><span className="pf-ph-no">✓</span><div><b>节点模板与变量绑定引擎</b><p>复用现有迁移转换引擎（converter）</p></div></div>
          <div className="pf-ph-step"><span className="pf-ph-no">✓</span><div><b>AgentFlow 完整接口链</b><p>创建 / 写草稿 / 发布 / 版本 / 删除均已封装</p></div></div>
          <div className="pf-ph-step"><span className="pf-ph-no">✓</span><div><b>SSE 事件与阶段化执行模式</b><p>复用迁移管线的进度、日志与校验闭环</p></div></div>
          <div className="pf-ph-step"><span className="pf-ph-no">✓</span><div><b>《AgentFlow 构建方法总结》</b><p>四步法 + 14 项避坑清单已固化为设计依据</p></div></div>
        </div>
        <div className="pf-ph-card">
          <h3>支持的节点类型</h3>
          <div className="ph-sub">依据现场实测 DSL 规范</div>
          <div className="pf-ph-step"><span className="pf-ph-no">AI</span><div><b>llm · intent · react · knowledge</b><p>大模型、意图识别、智能体工具调用、知识库检索</p></div></div>
          <div className="pf-ph-step"><span className="pf-ph-no">流</span><div><b>start · end · condition · loop · parallel · aggregate</b><p>开始/结束、条件分流、循环、并行与汇合</p></div></div>
          <div className="pf-ph-step"><span className="pf-ph-no">接</span><div><b>api · script · sub_workflow</b><p>外部接口、脚本节点、子流程调用</p></div></div>
          <div className="pf-ph-step"><span className="pf-ph-no">人</span><div><b>human · reply · doc_render</b><p>人机交互、消息回复、文书渲染（Chatbot）</p></div></div>
        </div>
      </div>
      <div className="pf-ph-back"><a onClick={() => props.onGo('#/home')}>← 返回工作台</a></div>
    </div>
  );
}

export function PromptsPage(props: { onGo: (hash: string) => void }) {
  return (
    <div className="pf-placeholder">
      <section className="pf-ph-hero" style={{ background: 'linear-gradient(120deg, #1e293b, #334155 55%, #475569)' }}>
        <span className="pf-ph-pill">PLANNED · 二期</span>
        <h1>提示词版本管理 · 规划中</h1>
        <p>
          管理 AgentFlow 工作流中 llm 节点的提示词：版本快照、差异对比、一键回滚、发布记录与跨工作流批量替换，
          让每一次提示词调整都有据可查、可回退。
        </p>
      </section>

      <div className="pf-ph-grid">
        <div className="pf-ph-card">
          <h3>版本快照</h3>
          <div className="ph-sub">按「工作流 + 版本」自动抽取各 llm 节点 system / user 提示词存档</div>
          <div className="pf-ph-step"><span className="pf-ph-no">1</span><div><b>自动采集</b><p>读取工作流 DSL，抽取提示词并归一化存储</p></div></div>
          <div className="pf-ph-step"><span className="pf-ph-no">2</span><div><b>触发时机</b><p>每次发布自动快照 + 手动快照</p></div></div>
        </div>
        <div className="pf-ph-card">
          <h3>差异对比与回滚</h3>
          <div className="ph-sub">提示词与工作流版本解耦存储，回滚生成新版本而非覆盖历史</div>
          <div className="pf-ph-step"><span className="pf-ph-no">1</span><div><b>逐行 diff</b><p>任意两个版本对比，增删行高亮</p></div></div>
          <div className="pf-ph-step"><span className="pf-ph-no">2</span><div><b>一键回滚</b><p>选择历史版本 → 生成新 DSL → 重新发布生效</p></div></div>
        </div>
        <div className="pf-ph-card">
          <h3>审计与批量替换</h3>
          <div className="ph-sub">所有变更留痕可追溯</div>
          <div className="pf-ph-step"><span className="pf-ph-no">1</span><div><b>发布记录</b><p>谁、何时、改了什么、发布到哪个工作流版本</p></div></div>
          <div className="pf-ph-step"><span className="pf-ph-no">2</span><div><b>批量替换</b><p>跨多个工作流统一替换某段提示词（如机构名称变更）</p></div></div>
        </div>
      </div>
      <div className="pf-ph-back"><a onClick={() => props.onGo('#/home')}>← 返回工作台</a></div>
    </div>
  );
}
