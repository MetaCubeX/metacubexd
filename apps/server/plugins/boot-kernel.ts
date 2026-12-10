import { defineNitroPlugin } from 'nitropack/runtime'
import { getAgent } from '../lib/supervisor'

// All-in-One Server: Nitro is otherwise lazy — the agent only acts on
// /api/control requests — so without this the Bundled Kernel never spawns and
// CLASH_API_PORT / MIXED_PORT stay closed (#2067).
//
// Start it on boot, fire-and-forget so a slow or failing kernel can't wedge
// server startup; the supervisor's crash watchdog and the dashboard's Start
// action cover recovery.
export default defineNitroPlugin((nitroApp) => {
  const { supervisor, scheduler, backupScheduler } = getAgent()
  console.log('[kernel] starting bundled mihomo on boot…')
  supervisor
    .start()
    .then((s) =>
      console.log(`[kernel] ${s.status}${s.pid ? ` (pid ${s.pid})` : ''}`),
    )
    .catch((err) => console.error('[kernel] failed to start on boot:', err))

  // Drive Remote Profile auto-update on each 60s tick (#2107) and optional
  // scheduled WebDAV backups.
  scheduler.start()
  backupScheduler?.start()
  console.log('[profiles] auto-update scheduler started')

  // Gracefully stop schedulers and the Bundled Kernel when Nitro shuts down.
  nitroApp.hooks.hook('close', async () => {
    scheduler.stop()
    backupScheduler?.stop()
    await supervisor.dispose()
  })
})
