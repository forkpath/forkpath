import { createFileRoute } from '@tanstack/react-router'
import { pageOptions } from '../components/PublicPage'
export const Route = createFileRoute('/{-$locale}/things/$slug')(pageOptions('things'))
