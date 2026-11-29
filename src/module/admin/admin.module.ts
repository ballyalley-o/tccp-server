import { Application }      from 'express'
import { PathDir }          from '@config/dir.config'
import { AdminSystemRoute } from '@module/admin/admin.system'

import AdminConsoleRoute from './admin.console/route'

const registerAdminRoute = (app: Application) => {
  app.use(PathDir.SYSTEM, AdminSystemRoute)
  app.use(PathDir.ADMIN, AdminConsoleRoute)
}

/**
 * @path - {baseUrl}/api/{apiVer}/admin
 */
export { registerAdminRoute }
