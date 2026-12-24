import Link from "next/link";
import { Lock, LogIn, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ROUTES } from "@/lib/constants";

/** What a guest finds where an account is needed: why, and the way in. */
export function AccountGate({ title, text }: { title: string; text: string }) {
  return (
    <Card>
      <CardContent className="flex flex-col items-center justify-center gap-4 px-6 py-16 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-sunset-orange/10 text-sunset-orange">
          <Lock className="h-6 w-6" />
        </div>
        <div className="space-y-1.5 max-w-sm">
          <p className="text-base font-semibold text-snow-peak">{title}</p>
          <p className="text-xs leading-relaxed text-mist">{text}</p>
        </div>
        <div className="flex flex-col sm:flex-row gap-2 pt-2">
          <Link href={ROUTES.SIGNUP}>
            <Button className="gap-1.5 w-full sm:w-auto">
              <UserPlus className="w-3.5 h-3.5" />
              Create free account
            </Button>
          </Link>
          <Link href={ROUTES.LOGIN}>
            <Button variant="ghost" className="gap-1.5 w-full sm:w-auto">
              <LogIn className="w-3.5 h-3.5" />
              I already have an account
            </Button>
          </Link>
        </div>
      </CardContent>
    </Card>
  );
}
