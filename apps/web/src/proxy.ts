import { NextResponse, type NextRequest } from "next/server";
import { jwtVerify } from "jose";

/**
 * Page guard. When SESSION_SECRET is set (always in production), every
 * page except /login needs a valid session cookie issued by the API.
 * Data endpoints are protected by the API itself regardless.
 */
export async function proxy(req: NextRequest) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) return NextResponse.next();
  const token = req.cookies.get("ict_session")?.value;
  if (token) {
    try {
      await jwtVerify(token, new TextEncoder().encode(secret), { algorithms: ["HS256"] });
      return NextResponse.next();
    } catch {
      /* fall through to login */
    }
  }
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = `?next=${encodeURIComponent(req.nextUrl.pathname)}`;
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!login|api|_next/static|_next/image|icon.svg|favicon.ico).*)"],
};
