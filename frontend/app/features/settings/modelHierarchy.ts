import {
  MODEL_PURPOSES,
  MODEL_PURPOSE_PARENTS,
  type ModelPurpose,
  type ModelPurposeItem,
  type PackageRoute,
  type PersonalRoute,
} from "~/lib/api/access";
import { formatRoutePricing, isSearchApiRoute } from "~/lib/credit-pricing";

const PURPOSE_LABELS = new Map<ModelPurpose, string>(
  MODEL_PURPOSES.map((item) => [item.value, item.label]),
);

const TOP_LEVEL_PURPOSES: readonly ModelPurposeItem[] = MODEL_PURPOSES.filter(
  (item) => !item.parent,
);

export function getPurposeLabel(purpose: ModelPurpose, extraChoices?: readonly ModelPurposeItem[]): string {
  return extraChoices?.find((item) => item.value === purpose)?.label
    ?? PURPOSE_LABELS.get(purpose)
    ?? purpose;
}

export function getPurposeChildren(
  parent: ModelPurpose,
  choices: readonly ModelPurposeItem[] = MODEL_PURPOSES,
  routeParents: Partial<Record<ModelPurpose, ModelPurpose>> = MODEL_PURPOSE_PARENTS,
): ModelPurposeItem[] {
  return choices.filter((item) => (routeParents[item.value] ?? item.parent) === parent);
}

export function isConfiguredPlatformRoute(route: Pick<PackageRoute, "purpose" | "model_name" | "web_search_adapter"> | undefined): boolean {
  if (!route) return false;
  return Boolean(route.model_name?.trim())
    || (route.purpose === "web_search" && route.web_search_adapter === "search_api");
}

export function formatPlatformRouteModel(route: Pick<PackageRoute, "purpose" | "model_name" | "web_search_adapter">): string {
  if (isSearchApiRoute(route)) return "搜索引擎 API";
  return (route.model_name ?? "").trim();
}

export function resolvePlatformPackageRoute(
  platformRoutes: readonly PackageRoute[],
  purpose: ModelPurpose,
  routeParents: Partial<Record<ModelPurpose, ModelPurpose>> = MODEL_PURPOSE_PARENTS,
): { route: PackageRoute | undefined; inheritedFrom: ModelPurpose | null } {
  const exact = platformRoutes.find(
    (item) => item.purpose === purpose && isConfiguredPlatformRoute(item),
  );
  if (exact) return { route: exact, inheritedFrom: null };

  const parent = routeParents[purpose] ?? MODEL_PURPOSE_PARENTS[purpose];
  if (parent) {
    const parentRoute = platformRoutes.find(
      (item) => item.purpose === parent && isConfiguredPlatformRoute(item),
    );
    if (parentRoute) {
      return {
        route: { ...parentRoute, purpose },
        inheritedFrom: parent,
      };
    }
  }
  return { route: undefined, inheritedFrom: null };
}

export function isExplicitPlatformChild(
  platformRoutes: readonly PackageRoute[],
  childPurpose: ModelPurpose,
): boolean {
  return platformRoutes.some(
    (item) => item.purpose === childPurpose && isConfiguredPlatformRoute(item),
  );
}

export function isPlatformChildOverridden(
  platformRoutes: readonly PackageRoute[],
  childPurpose: ModelPurpose,
  routeParents: Partial<Record<ModelPurpose, ModelPurpose>> = MODEL_PURPOSE_PARENTS,
): boolean {
  const parent = routeParents[childPurpose] ?? MODEL_PURPOSE_PARENTS[childPurpose];
  if (!parent) return false;
  const exactChild = platformRoutes.find(
    (item) => item.purpose === childPurpose && isConfiguredPlatformRoute(item),
  );
  if (!exactChild) return false;
  const parentRoute = resolvePlatformPackageRoute(platformRoutes, parent, routeParents).route;
  if (!parentRoute) return true;
  return (
    formatPlatformRouteModel(exactChild) !== formatPlatformRouteModel(parentRoute)
    || Boolean(exactChild.thinking) !== Boolean(parentRoute.thinking)
  );
}

export type PlatformTrackChildSummary = {
  purpose: ModelPurpose;
  label: string;
  route: PackageRoute | undefined;
  modelText: string;
  pricingText: string | null;
  explicit: boolean;
  overridden: boolean;
  inheritsParent: boolean;
};

export type PlatformTrackGroupSummary = {
  purpose: ModelPurpose;
  label: string;
  parentRoute: PackageRoute | undefined;
  customized: boolean;
  customizedCount: number;
  totalChildren: number;
  displayModel: string;
  displayPricingText: string | null;
  displayRoute: PackageRoute | undefined;
  children: PlatformTrackChildSummary[];
};

export function summarizePlatformParent(
  platformRoutes: readonly PackageRoute[],
  parentPurpose: ModelPurpose,
  childPurposes: readonly ModelPurpose[],
  {
    hasKnownPlatformPackage = true,
    emptyLabel = "当前套餐未包含",
    routeParents = MODEL_PURPOSE_PARENTS,
  }: {
    hasKnownPlatformPackage?: boolean;
    emptyLabel?: string;
    routeParents?: Partial<Record<ModelPurpose, ModelPurpose>>;
  } = {},
): PlatformTrackGroupSummary {
  const parentLabel = getPurposeLabel(parentPurpose);
  const parentRoute = resolvePlatformPackageRoute(platformRoutes, parentPurpose, routeParents).route;
  const children: PlatformTrackChildSummary[] = childPurposes.map((childPurpose) => {
    const resolved = resolvePlatformPackageRoute(platformRoutes, childPurpose, routeParents);
    const explicit = isExplicitPlatformChild(platformRoutes, childPurpose);
    const overridden = isPlatformChildOverridden(platformRoutes, childPurpose, routeParents);
    const modelText = resolved.route
      ? formatPlatformRouteModel(resolved.route)
      : (hasKnownPlatformPackage ? emptyLabel : "由平台提供");
    const pricingText = resolved.route && !isSearchApiRoute(resolved.route)
      ? formatRoutePricing(resolved.route)
      : null;
    return {
      purpose: childPurpose,
      label: getPurposeLabel(childPurpose),
      route: resolved.route,
      modelText,
      pricingText,
      explicit,
      overridden,
      inheritsParent: !explicit && resolved.inheritedFrom === parentPurpose,
    };
  });

  const customizedCount = children.filter((item) => item.overridden).length;
  const customized = customizedCount > 0;
  const displayRoute = parentRoute;
  const displayModel = parentRoute
    ? formatPlatformRouteModel(parentRoute)
    : (hasKnownPlatformPackage ? emptyLabel : "由平台提供");
  const displayPricingText = displayRoute
    ? (isSearchApiRoute(displayRoute) ? "按搜索引擎 API 计费" : formatRoutePricing(displayRoute))
    : "暂未同步单价";

  return {
    purpose: parentPurpose,
    label: parentLabel,
    parentRoute,
    customized,
    customizedCount,
    totalChildren: children.length,
    displayModel,
    displayPricingText,
    displayRoute,
    children,
  };
}

export function buildPlatformCatalogGroups(
  platformRoutes: readonly PackageRoute[],
): PlatformTrackGroupSummary[] {
  const knownRoutes = platformRoutes.filter((route) => isConfiguredPlatformRoute(route));
  const groups: PlatformTrackGroupSummary[] = [];

  for (const topItem of TOP_LEVEL_PURPOSES) {
    const canonicalChildren = getPurposeChildren(topItem.value);
    const directPresent = knownRoutes.some((route) => route.purpose === topItem.value);
    const childPresent = canonicalChildren.some((child) =>
      knownRoutes.some((route) => route.purpose === child.value),
    );
    if (!directPresent && !childPresent) continue;

    groups.push(
      summarizePlatformParent(
        knownRoutes,
        topItem.value,
        canonicalChildren.map((child) => child.value),
      ),
    );
  }

  for (const route of knownRoutes) {
    if (!PURPOSE_LABELS.has(route.purpose)) {
      groups.push(summarizePlatformParent(knownRoutes, route.purpose, []));
    }
  }

  return groups;
}

export function personalChildDiffersFromParent({
  parentSaved,
  childSaved,
}: {
  parentSaved: PersonalRoute;
  childSaved: PersonalRoute;
  platformRoutes?: readonly PackageRoute[];
  childPurpose?: ModelPurpose;
  routeParents?: Partial<Record<ModelPurpose, ModelPurpose>>;
}): boolean {
  const childEffective = childSaved.source === "inherit" ? parentSaved : childSaved;

  if (childEffective.source !== parentSaved.source) {
    return true;
  }
  if (childEffective.source === "custom") {
    return (
      (childEffective.connection_id ?? null) !== (parentSaved.connection_id ?? null)
      || (childEffective.model_name ?? "").trim() !== (parentSaved.model_name ?? "").trim()
      || Boolean(childEffective.thinking) !== Boolean(parentSaved.thinking)
      || Boolean(childEffective.fallback_to_platform) !== Boolean(parentSaved.fallback_to_platform)
    );
  }
  // 父子同为平台路由（inherit 或旧版遗留的显式 platform）视为一致跟随平台，不因套餐自带子项配置标为自定义。
  return false;
}

export function isPersonalGroupCustomized(
  parentSaved: PersonalRoute,
  childOverriddenFlags: readonly boolean[] = [],
): boolean {
  return parentSaved.source === "custom" || childOverriddenFlags.some(Boolean);
}
