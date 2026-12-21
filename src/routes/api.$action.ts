import { createFileRoute } from '@tanstack/react-router'
import { api } from '../server/api'
export const Route = createFileRoute('/api/$action')({
	server: { handlers: { POST: ({ request, params }) => api(request, params.action) } }
})
