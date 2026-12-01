"use client";

import { useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { startPurge } from "./purge-run";

interface Props {
  brandId: string;
  assetIds: string[];
  onClose: () => void;
  /** Called the moment Delete is pressed, after the dialog is told to close (clear the selection, or leave the page). */
  onStarted?: () => void;
}

/**
 * Confirms, then deletes the assets for good (files and rows). Pressing Delete closes the dialog at once: the cards leave the
 * grid and a toast follows the delete (components/assets/purge-run.ts). Assets used in a post are kept by the server.
 */
export function PurgeDialog({ brandId, assetIds, onClose, onStarted }: Props) {
  const queryClient = useQueryClient();
  const submitted = useRef(false);
  const n = assetIds.length;

  function confirm() {
    if (submitted.current) return; // a second click before the dialog is gone
    submitted.current = true;
    startPurge(queryClient, brandId, assetIds);
    onStarted?.();
    onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Delete {n} {n === 1 ? "asset" : "assets"}?</DialogTitle>
          <DialogDescription>
            The {n === 1 ? "file is" : "files are"} removed from storage and cannot be recovered. Assets that are used in a post are kept.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={confirm}>
            Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
