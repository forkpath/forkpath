import { createFileRoute } from '@tanstack/react-router'
import { pageOptions } from '../components/PublicPage'
export const Route = createFileRoute('/{-$locale}/posts/$slug')(pageOptions('posts'))
