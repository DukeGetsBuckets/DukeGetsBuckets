"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { humanizeKey, setCategoryLabels } from "@/lib/format";
import type { Category } from "@/lib/types";

interface TaxCtx {
  categories: Category[];
  label: (key: string) => string;
  reload: () => void;
}
const Ctx = createContext<TaxCtx>({ categories: [], label: humanizeKey, reload: () => {} });
export const useTaxonomy = () => useContext(Ctx);

export function TaxonomyProvider({ children, enabled }: { children: React.ReactNode; enabled: boolean }) {
  const [categories, setCategories] = useState<Category[]>([]);
  const reload = useCallback(() => {
    api.categories().then(
      (r) => {
        setCategories(r.categories);
        setCategoryLabels(r.categories);
      },
      () => {},
    );
  }, []);
  useEffect(() => {
    if (enabled) reload();
  }, [enabled, reload]);
  const label = useCallback(
    (key: string) => categories.find((c) => c.key === key)?.label ?? humanizeKey(key),
    [categories],
  );
  return <Ctx.Provider value={{ categories, label, reload }}>{children}</Ctx.Provider>;
}
