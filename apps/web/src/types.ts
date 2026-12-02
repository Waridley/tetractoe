export type Theme = "light" | "dark" | "sanctuary" | "contrast";

export type ViewMode = "top-down" | "3d";

export interface DisplaySettings {
  uiScale: number;
  theme: Theme;
  viewMode: ViewMode;
  showLabels: boolean;
}
