"use client";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { initialsOf } from "@/lib/assets/people-rules";
import { cn } from "@/lib/utils";

interface Props {
  name: string;
  photoUrl: string | null;
  className?: string;
}

/** A person's face photo, or their initials when there is none (or it fails to load). */
export function PersonAvatar({ name, photoUrl, className }: Props) {
  return (
    <Avatar className={cn("size-8", className)}>
      {photoUrl && <AvatarImage src={photoUrl} alt={name} className="object-cover" />}
      <AvatarFallback className="bg-muted font-medium text-muted-foreground">{initialsOf(name)}</AvatarFallback>
    </Avatar>
  );
}
