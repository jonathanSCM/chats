/**
 * Actualiza un formulario cuando llegan datos nuevos del servidor sin pisar lo que la persona
 * todavía no guardó: solo cambia los campos que seguían igual a la última versión conocida.
 */
export function mergeDraft<T extends Record<string, string>>(draft: T, base: T, next: T): T {
  const merged = { ...draft };
  for (const key of Object.keys(next) as (keyof T)[]) {
    if (draft[key] === base[key]) merged[key] = next[key];
  }
  return merged;
}
