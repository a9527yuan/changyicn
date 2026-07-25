export type Permission = "batch" | "free" | "results" | "admin";

export type Session = {
  kind: "admin" | "staff" | "customer";
  permissions: readonly Permission[];
};

export type NavPage = "home" | "create" | "tasks" | "results" | "settings";
