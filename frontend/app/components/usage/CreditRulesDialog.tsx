import { ArrowUpRight } from "lucide-react";
import { useEffect, useState } from "react";
import { T2Button } from "~/components/ui/t2-button";
import { T2HelpIcon } from "~/components/ui/t2-help";
import { ThemedDialog } from "~/components/ui/themed-dialog";
import { useAccess } from "~/features/access/AccessProvider";
import { useSettingsVisible } from "~/features/settings/useSettingsApi";
import type { ModelPurpose, PackageRoute } from "~/lib/api/access";
import {
  buildCreditExample,
  normalizeDecimalText,
  selectExampleRoute,
  selectSecondaryRequestRoute,
} from "~/lib/credit-pricing";

export type UsageRuleTopic = "formula" | "balance" | "unknown" | "scope";

export type UsageRulesContextProps = {
  /** 单用途情境（如模型配置弹窗）直接绑定唯一已解析路由，避免缺失单价时错退回其它模型。 */
  route?: PackageRoute | null;
  /** 明确传入套餐路由数组（含已知空包 []）；未传时仅在匹配当前组包的前提下回落到 /access/me 快照。 */
  routes?: readonly PackageRoute[];
  cycleGrant?: string | null;
  expectedPackageId?: number | null;
  expectedRevisionId?: number | null;
  preferredPurpose?: ModelPurpose;
  scopeLabel?: string;
  quotaKind?: "issued" | "configured";
  /** 仅在设置页「用量与套餐」的 Credit 帮助弹窗中展示 1 Credit = $1 映射说明。 */
  showDollarRate?: boolean;
};

const RULE_TOPICS: readonly { value: UsageRuleTopic; label: string }[] = [
  { value: "formula", label: "计算方式" },
  { value: "balance", label: "额度" },
  { value: "unknown", label: "用量未返回" },
  { value: "scope", label: "统计范围" },
];

export function useResolvedCreditContext(props: UsageRulesContextProps) {
  const { snapshot } = useAccess();
  let routes: readonly PackageRoute[] | undefined;
  if (props.route !== undefined) {
    routes = props.route ? [props.route] : [];
  } else if (props.routes !== undefined) {
    routes = props.routes;
  } else if (snapshot?.platform_package) {
    const pkg = snapshot.platform_package;
    const matchesPackage = props.expectedPackageId == null || pkg.id === props.expectedPackageId;
    const matchesRevision = props.expectedRevisionId == null || pkg.revision_id === props.expectedRevisionId;
    if (matchesPackage && matchesRevision) {
      routes = pkg.routes;
    }
  }
  const cycleGrant = props.cycleGrant !== undefined
    ? props.cycleGrant
    : snapshot?.group?.credits_per_cycle ?? null;
  return { routes, cycleGrant };
}

export function UsageRules({
  topic = "balance",
  route,
  routes,
  cycleGrant,
  preferredPurpose,
  scopeLabel,
  quotaKind = "issued",
  showDollarRate = false,
}: UsageRulesContextProps & { topic?: UsageRuleTopic }) {
  if (topic === "formula") {
    const effectiveRoutes = route !== undefined ? (route ? [route] : []) : routes;
    const primaryRoute = selectExampleRoute(effectiveRoutes, preferredPurpose);
    const primaryExample = buildCreditExample(primaryRoute, cycleGrant);
    const secondaryRoute = route === undefined
      ? selectSecondaryRequestRoute(effectiveRoutes, primaryRoute)
      : null;
    const secondaryExample = secondaryRoute && secondaryRoute.pricing?.mode === "request"
      ? buildCreditExample(secondaryRoute, cycleGrant)
      : null;
    const formattedGrant = cycleGrant ? normalizeDecimalText(cycleGrant) : null;
    const quotaCaption = quotaKind === "configured" ? "该套餐每周期配置额度" : "本周期已发放额度";

    return <div className="credit-rules-formula">
      <section className="credit-formula-block" aria-label="计算公式">
        <h4>计费说明</h4>
        <div className="credit-formula-card">
          {showDollarRate ? (
            <p className="credit-formula-equation">
              <strong>统一货币尺度</strong>
              <span className="credit-formula-sub">1 Credit = $1，套餐额度与每次消耗均按美元价格直接结算。</span>
            </p>
          ) : null}
          <p className="credit-formula-equation">
            <strong>按网关实际消费结算</strong>
            <span className="credit-formula-sub">标准模型按输入 / 输出每 1M Tokens 或单次固定价格计费；支持峰谷时段或用量阶梯的模型按实际消费阶梯计费，一切以网关实际消费账本为准。</span>
          </p>
        </div>
      </section>

      <section className="credit-formula-block" aria-label="模型实算示例">
        <h4>{primaryExample ? `当前模型 ${primaryExample.modelName}` : "当前模型暂未同步单价"}</h4>
        {scopeLabel ? <p className="credit-formula-scope">{scopeLabel}</p> : null}
        {primaryExample?.kind === "token" ? (
          <dl className="credit-example-card">
            <div>
              <dt>每 1M Tokens 单价</dt>
              <dd>输入 {primaryExample.inputPer1m} / 输出 {primaryExample.outputPer1m} Credits</dd>
            </div>
            {primaryExample.sampleCredits !== null ? (
              <div>
                <dt>参考样例</dt>
                <dd>{primaryExample.sampleTokensLabel} ≈ {primaryExample.sampleCredits} Credits</dd>
              </div>
            ) : null}
            {primaryExample.estimatedSampleRuns !== null && formattedGrant ? (
              <div>
                <dt>{quotaCaption}</dt>
                <dd>{formattedGrant} Credits 约合 {primaryExample.estimatedSampleRuns} 次{primaryExample.sampleActionLabel}</dd>
              </div>
            ) : null}
          </dl>
        ) : primaryExample?.kind === "request" ? (
          <dl className="credit-example-card">
            <div>
              <dt>单次固定消耗</dt>
              <dd>每次 {primaryExample.unitRate} Credits</dd>
            </div>
            {primaryExample.estimatedRuns !== null && formattedGrant ? (
              <div>
                <dt>{quotaCaption}</dt>
                <dd>{formattedGrant} Credits 约可使用 {primaryExample.estimatedRuns} 次</dd>
              </div>
            ) : null}
          </dl>
        ) : primaryExample?.kind === "tiered_expr" ? (
          <dl className="credit-example-card">
            <div>
              <dt>动态与阶梯计价</dt>
              <dd>按用量、上下文或时段计价，以实际消费为准</dd>
            </div>
          </dl>
        ) : (
          <p className="credit-formula-empty">
            暂未同步当前模型单价；平台模型单价以最近有效目录为准，使用自定义 API 连接不会扣除平台 Credits。
          </p>
        )}
        {secondaryExample?.kind === "request" ? (
          <p className="credit-formula-extra">
            当前模型 {secondaryExample.modelName}（按次服务）：每次 {secondaryExample.unitRate} Credits
          </p>
        ) : null}
      </section>

      <section className="credit-formula-block" aria-label="扣费说明">
        <h4>结算与自定义模型</h4>
        <p className="credit-formula-note">
          平台调用由网关真实消费账本核对并入账，处理中或待入账调用不会按预扣金额长期锁定；自定义模型仅消耗你自己的供应商额度，不扣平台 Credits。
        </p>
      </section>
    </div>;
  }

  return <dl className="credit-rules-list">
    {topic === "balance" && <>
      <div>
        <dt>周期额度</dt>
        <dd>按真实时间连续30天计算，剩余额度不结转；权益到期时当前余额作废。</dd>
      </div>
      <div>
        <dt>消费与待入账</dt>
        <dd>平台请求按网关真实消费账本结算，在途或待核对调用不会锁定虚拟预扣金额。自定义模型不扣平台额度。</dd>
      </div>
    </>}
    {topic === "unknown" && <div>
      <dt>用量未返回</dt>
      <dd>超时、中断或未记录到真实消费的调用不按估算扣费；后续完成对账时仅依据网关实际消费记录补齐结算，刷新只读取已保存的记录。</dd>
    </div>}
    {topic === "scope" && <>
      <div>
        <dt>角色与分类</dt>
        <dd>角色消费属于账号消费。兴趣是生活的子项，共享调用只计算一次。</dd>
      </div>
      <div>
        <dt>调用与消息</dt>
        <dd>一次操作可能使用多个模型服务，后台活动也会调用；调用次数不等于消息数。</dd>
      </div>
    </>}
  </dl>;
}

export function CreditRulesPanel({
  route,
  routes,
  cycleGrant,
  expectedPackageId,
  expectedRevisionId,
  preferredPurpose,
  scopeLabel,
  quotaKind = "issued",
  showDollarRate = false,
  defaultTopic = "formula",
}: UsageRulesContextProps & { defaultTopic?: UsageRuleTopic }) {
  const [topic, setTopic] = useState<UsageRuleTopic>(defaultTopic);
  const resolved = useResolvedCreditContext({
    route,
    routes,
    cycleGrant,
    expectedPackageId,
    expectedRevisionId,
    preferredPurpose,
    scopeLabel,
  });
  return <div className="credit-rules-body">
    <nav aria-label="Credit 计算与用量说明主题" className="credit-rules-tabs">
      {RULE_TOPICS.map(item => (
        <T2Button
          key={item.value}
          type="button"
          variant="ghost"
          size="sm"
          aria-pressed={topic === item.value}
          className={topic === item.value ? "credit-rules-tab-active" : undefined}
          onClick={() => setTopic(item.value)}
        >
          {item.label}
        </T2Button>
      ))}
    </nav>
    <div>
      <UsageRules
        topic={topic}
        route={route}
        routes={resolved.routes}
        cycleGrant={resolved.cycleGrant}
        preferredPurpose={preferredPurpose}
        scopeLabel={scopeLabel}
        quotaKind={quotaKind}
        showDollarRate={showDollarRate}
      />
    </div>
  </div>;
}

export function CreditRulesTrigger({
  variant = "icon",
  label,
  title = "Credit 计算方式与用量说明",
  defaultTopic = "formula",
  route,
  routes,
  cycleGrant,
  expectedPackageId,
  expectedRevisionId,
  preferredPurpose,
  scopeLabel,
  quotaKind = "issued",
  showDollarRate = false,
}: UsageRulesContextProps & {
  variant?: "icon" | "button";
  label?: string;
  title?: string;
  defaultTopic?: UsageRuleTopic;
}) {
  const [open, setOpen] = useState(false);
  const visible = useSettingsVisible();
  useEffect(() => {
    if (!visible && open) setOpen(false);
  }, [visible, open]);
  const active = open && visible;

  return <>
    {variant === "icon" ? (
      <button
        type="button"
        className="credit-rules-icon-trigger"
        aria-label={label || "查看 Credit 计算方式"}
        title={label || "查看 Credit 计算方式"}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <T2HelpIcon />
      </button>
    ) : (
      <T2Button type="button" variant="ghost" size="sm" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {label || "Credit 计算方式"}
        <ArrowUpRight className="size-4" aria-hidden="true" />
      </T2Button>
    )}
    <ThemedDialog
      open={active}
      scrollBody
      title={title}
      confirmLabel="知道了"
      cancelLabel={null}
      onClose={() => setOpen(false)}
      onConfirm={() => setOpen(false)}
    >
      {active ? (
        <CreditRulesPanel
          route={route}
          routes={routes}
          cycleGrant={cycleGrant}
          expectedPackageId={expectedPackageId}
          expectedRevisionId={expectedRevisionId}
          preferredPurpose={preferredPurpose}
          scopeLabel={scopeLabel}
          quotaKind={quotaKind}
          showDollarRate={showDollarRate}
          defaultTopic={defaultTopic}
        />
      ) : null}
    </ThemedDialog>
  </>;
}
