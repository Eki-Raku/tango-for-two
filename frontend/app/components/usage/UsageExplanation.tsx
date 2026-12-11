import {
  CreditRulesTrigger,
  UsageRules,
  type UsageRuleTopic,
  type UsageRulesContextProps,
} from "./CreditRulesDialog";

export { UsageRules };

export function UsageExplanation({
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
  label = "Credit 计算方式",
}: UsageRulesContextProps & {
  defaultTopic?: UsageRuleTopic;
  label?: string;
}) {
  return <CreditRulesTrigger
    variant="button"
    label={label}
    defaultTopic={defaultTopic}
    route={route}
    routes={routes}
    cycleGrant={cycleGrant}
    expectedPackageId={expectedPackageId}
    expectedRevisionId={expectedRevisionId}
    preferredPurpose={preferredPurpose}
    scopeLabel={scopeLabel}
    quotaKind={quotaKind}
    showDollarRate={showDollarRate}
  />;
}
