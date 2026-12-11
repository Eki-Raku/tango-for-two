import { T2Combobox } from "~/components/ui/t2-combobox";
import { buildTimezoneOptions, searchTimezoneOptions } from "./timezoneCatalog";

const TIMEZONE_OPTIONS = buildTimezoneOptions();
type ProfileTimezoneFieldProps = { value: string; onChange: (value: string) => void; error?: string };

/** 时区目录与搜索语义留在 Profile；选择交互复用公共 combobox。 */
export function ProfileTimezoneField({ value, onChange, error }: ProfileTimezoneFieldProps) {
  return <T2Combobox value={value} onValueChange={onChange} options={TIMEZONE_OPTIONS} error={error}
    label={<>国家 / 地区与时区 <span className="text-destructive">*</span></>}
    emptyLabel="没有匹配的时区"
    placeholder="搜索国家、地区或城市"
    filterOptions={(_options, query) => searchTimezoneOptions(TIMEZONE_OPTIONS, query).slice(0, 80)} />;
}
