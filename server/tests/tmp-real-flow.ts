// 临时验证：真实 flowData 1.0.json → 转换引擎（离线，stub planner）
import { readFileSync } from 'node:fs';
import { convertFlow, resolveDsl } from '../src/converter/engine';
import { DepPlanner } from '../src/deps/planner';
import type { FlowJSON10, DepKind } from '../src/types';

const raw = JSON.parse(readFileSync('/Users/iping/Downloads/flowData 1.0.json', 'utf8'));
const flow: FlowJSON10 = raw.flowData ?? raw.data ?? raw;
console.log('nodes:', flow.nodes.length, 'edges:', flow.edges.length);

// stub planner：真实 planner 需要 db/settings，这里模拟（api/llm/subflow 全部占位标记）
import { buildLoopBody } from '../src/converter/loopSplitter';
const planner = new DepPlanner();
planner.plan = async (kind: DepKind, node: any, extra?: any) => {
  if (kind === 'loopbody') {
    const info = extra?.loopBody ?? buildLoopBody(node);
    return { kind, key: info.key, name: info.bodyName, status: 'mapped' as const, missingFields: [], sourceFlow: info.bodyFlow };
  }
  const key = `${kind}|${node.id}`;
  return { kind, key, name: node.properties?.nodeBase?.title ?? node.code, status: 'mapped' as const, missingFields: [], payload: undefined };
};

async function main() {
const result = await convertFlow(flow, planner.plan.bind(planner), { name: 'JC_08_22' });

const typeCount: Record<string, number> = {};
for (const n of result.dsl.nodes) typeCount[n.type] = (typeCount[n.type] ?? 0) + 1;
console.log('DSL 节点类型统计:', typeCount);
console.log('edges:', result.dsl.edges.length);
console.log('loopBodies:', [...result.loopBodies.keys()]);
for (const [k, info] of result.loopBodies) {
  console.log('loop body:', k, 'passName=', info.passName, 'passParams=', JSON.stringify(info.passParams), 'sourceExpr=', info.sourceExpr);
  const api = info.bodyFlow.nodes[1];
  console.log('  body api paramJson:', (api.properties?.option as any)?.paramJson);
  const start = info.bodyFlow.nodes[0];
  console.log('  body start params:', JSON.stringify((start.properties?.option as any)?.paramList));
}
console.log('loop 节点 data:', JSON.stringify(result.dsl.nodes.filter(n => n.type === 'loop').map(n => n.data), null, 2).slice(0, 1500));
console.log('warnings:', result.warnings.length);
for (const w of result.warnings.slice(0, 30)) console.log('  -', w);
console.log('apiStatuses:', JSON.stringify(result.apiStatuses));
}
main();

