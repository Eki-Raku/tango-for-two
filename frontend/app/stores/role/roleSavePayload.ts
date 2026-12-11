import type { RoleDetail } from "~/lib/api";
import { EVENT_TYPES } from "./roleAffectMetadata";

export const buildRoleSavePayload = (role: RoleDetail, includeAffect: boolean, isNewRole: boolean): Partial<RoleDetail> => {
  const payload: Partial<RoleDetail> = {
    ...(isNewRole ? { source_work: role.source_work } : { role_id: role.role_id, profile_revision: role.profile_revision }),
    role_name: role.role_name,
    role_name_en: role.role_name_en,
    companion_name: role.companion_name,
    role_timezone: role.role_timezone,
    role_background: role.role_background,
    tags: role.tags,
    speech_pattern: role.speech_pattern,
    world_setting: role.world_setting,
    extra_rules: role.extra_rules,
    summaries: role.summaries ? { background: role.summaries.background, speech_pattern: role.summaries.speech_pattern, world_setting: role.summaries.world_setting, extra_rules: role.summaries.extra_rules } : undefined,
  };

  if (isNewRole) payload.interaction_mode = role.interaction_mode;

  if (includeAffect) {
    Object.assign(payload, {
      base_point: role.base_point,
      event_deltas: role.event_deltas,
    });
  }

  return payload;
};

export const createDefaultRole = (): RoleDetail => ({
  interaction_mode: "remote",
  role_id: 0,
  role_name: "",
  role_name_en: "",
  companion_name: "",
  role_timezone: null,
  source_work: "",
  visual_reference_urls: [],
  role_background: "",
  role_appearance: "",
  speech_pattern: "",
  world_setting: "",
  extra_rules: "",
  summaries: {
    background: "",
    appearance: "",
    speech_pattern: "",
    world_setting: "",
    extra_rules: "",
  },
  base_point: {
    valence: 0,
    arousal: 0.5,
    control: 0.5,
    trust: 0.5,
    distance: 0.5,
    boundary: 0.5,
  },
  event_deltas: EVENT_TYPES.map((event) => ({
    delta_type: event.key,
    valence: 0,
    arousal: 0,
    control: 0,
    trust: 0,
    distance: 0,
    boundary: 0,
  })),
});
