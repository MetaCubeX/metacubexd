import { defineNitroPlugin } from 'nitropack/runtime'
import { startKernelOnBoot } from '../lib/boot-start'
import { getAgent } from '../lib/supervisor'

// All-in-One Server: Nitro is otherwise lazy — the agent only acts on
// /api/control requests — so without this the Bundled Kernel never spawns and
// CLASH_API_PORT / MIXED_PORT stay closed (#2067).
//
// Start it on boot, fire-and-forget so a slow or failing kernel can't wedge
// server startup. A kernel that is slow to become ready is tried again (#2314);
// the supervisor's crash watchdog and the dashboard's Start action cover the rest.
export default defineNitroPlugin((nitroApp) => {
  const { supervisor, scheduler, backupScheduler } = getAgent()
  console.log('[kernel] starting bundled mihomo on boot…')
  const cancelBootStart = startKernelOnBoot(supervisor)

  // Drive Remote Profile auto-update on each 60s tick (#2107) and optional
  // scheduled WebDAV backups.
  scheduler.start()
  backupScheduler?.start()
  console.log('[profiles] auto-update scheduler started')

  // Gracefully stop schedulers and the Bundled Kernel when Nitro shuts down.
  nitroApp.hooks.hook('close', async () => {
    cancelBootStart()
    scheduler.stop()
    backupScheduler?.stop()
    await supervisor.dispose()
  })
})
