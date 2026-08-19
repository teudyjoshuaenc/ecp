import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'

// Server-side client. A new one per request: the cookie store is request-scoped
// and must never be shared between users.
export async function createClient() {
  const cookieStore = await cookies()

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options),
            )
          } catch {
            // Called from a Server Component, which cannot write cookies. The
            // proxy refreshes the session, so this is safe to swallow.
          }
        },
      },
    },
  )
}
