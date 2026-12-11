/** Access response for isolated WorkshopShell browser fixtures. */
export function workshopFixtureAccessResponse() {
  return Response.json({
    code: 200,
    msg: "synthetic",
    data: { permissions: ["workshop.view", "workshop.generate", "roles.view", "tasks.view"], menus: [] },
  });
}
