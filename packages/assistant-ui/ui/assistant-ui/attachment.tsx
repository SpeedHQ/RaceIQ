"use client";

import { AttachmentPrimitive, ComposerPrimitive, MessagePrimitive, useAui, useAuiState } from "@assistant-ui/react";
import { AlertCircleIcon, FileText, Loader2Icon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { type FC, isValidElement, type PropsWithChildren, useContext, useEffect, useState } from "react";
import { TooltipIconButton } from "./tooltip-icon-button";
import { Avatar, AvatarFallback, AvatarImage } from "../host-components";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "../host-components";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../host-components";
import { RemoveFailedTurnContext } from "./thread-context";
import { cn } from "@raceiq/frontend-pure/class-names";
import { useAssistantUiHost } from "../host";


const useFileSrc = (file: File | undefined) => {
  const [src, setSrc] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!file) {
      setSrc(undefined);
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    setSrc(objectUrl);

    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [file]);

  return src;
};

const useAttachmentSrc = () => {
  const file = useAuiState((s): File | undefined => (s.attachment.type === "image" ? s.attachment.file : undefined));
  const src = useAuiState((s): string | undefined => {
    if (s.attachment.type !== "image" || s.attachment.file) return undefined;
    return s.attachment.content?.filter((c) => c.type === "image")[0]?.image;
  });
  return useFileSrc(file) ?? src;
};

type AttachmentPreviewProps = {
  src: string;
};

const AttachmentPreview: FC<AttachmentPreviewProps> = ({ src }) => {
  const { m } = useAssistantUiHost();
  const [isLoaded, setIsLoaded] = useState(false);
  return (
    <img
      src={src}
      alt={m.ai_chat_attachment_preview()}
      className={cn("block h-auto max-h-[80vh] w-auto max-w-full object-contain", isLoaded ? "aui-attachment-preview-image-loaded" : "aui-attachment-preview-image-loading invisible")}
      onLoad={() => setIsLoaded(true)}
    />
  );
};

const AttachmentPreviewDialog: FC<PropsWithChildren> = ({ children }) => {
  const { m } = useAssistantUiHost();
  const src = useAttachmentSrc();

  if (!src) return children;

  return (
    <Dialog>
      <DialogTrigger
        nativeButton={false}
        className="aui-attachment-preview-trigger hover:bg-accent/50 cursor-pointer transition-colors"
        render={isValidElement(children) ? children : <button type="button" />}
      />
      <DialogContent className="aui-attachment-preview-dialog-content max-w-3xl p-2 [&>button]:rounded-full [&>button]:bg-foreground/60 [&>button]:p-1 [&>button]:opacity-100 [&>button]:ring-0! [&>button]:hover:[&_svg]:text-destructive [&_svg]:text-background">
        <DialogTitle className="aui-sr-only sr-only">{m.ai_chat_image_attachment_preview()}</DialogTitle>
        <div className="aui-attachment-preview bg-background relative mx-auto flex max-h-[80dvh] w-full items-center justify-center overflow-hidden">
          <AttachmentPreview src={src} />
        </div>
      </DialogContent>
    </Dialog>
  );
};

const AttachmentThumb: FC = () => {
  const { m } = useAssistantUiHost();
  const src = useAttachmentSrc();

  return (
    <Avatar className="aui-attachment-tile-avatar h-full w-full rounded-none">
      <AvatarImage src={src} alt={m.ai_chat_attachment_preview()} className="aui-attachment-tile-image object-cover" />
      <AvatarFallback>
        <FileText className="aui-attachment-tile-fallback-icon text-muted-foreground size-8" />
      </AvatarFallback>
    </Avatar>
  );
};

const AttachmentUI: FC = () => {
  const { m } = useAssistantUiHost();
  const aui = useAui();
  const isComposer = aui.attachment.source !== "message";

  const isImage = useAuiState((s) => s.attachment.type === "image");
  const typeLabel = useAuiState((s) => {
    const type = s.attachment.type;
    switch (type) {
      case "image":
        return m.ai_chat_attachment_image();
      case "document":
        return m.ai_chat_attachment_document();
      case "file":
        return m.ai_chat_attachment_file();
      default:
        return type;
    }
  });

  const uploadState = useAuiState((s) =>
    s.attachment.status.type === "running" ? "uploading" : s.attachment.status.type === "incomplete" && s.attachment.status.reason === "error" ? "error" : undefined,
  );
  const isUploading = uploadState === "uploading";
  const isError = uploadState === "error";

  const errorMessage = useAuiState((s) => (s.attachment.status.type === "incomplete" && s.attachment.status.reason === "error" ? (s.attachment.status.message ?? m.ai_chat_upload_failed()) : undefined));

  return (
    <TooltipProvider>
      <Tooltip>
        <AttachmentPrimitive.Root className={cn("aui-attachment-root relative", isImage && !isComposer && "aui-attachment-root-message only:*:first:size-24")}>
          <AttachmentPreviewDialog>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  className={cn(
                    "aui-attachment-tile bg-muted relative size-14 cursor-pointer overflow-hidden rounded-[calc(var(--composer-radius)-var(--composer-padding))] border transition-opacity hover:opacity-75",
                    isError && "border-destructive",
                  )}
                  aria-label={m.ai_chat_attachment_aria({ type: typeLabel, status: isError ? m.ai_chat_upload_failed() : isUploading ? m.ai_chat_uploading() : "" })}
                />
              }
            >
              <AttachmentThumb />
              {isUploading && (
                <div aria-hidden="true" className="aui-attachment-tile-uploading bg-background/60 absolute inset-0 flex items-center justify-center backdrop-blur-[1px]">
                  <Loader2Icon className="text-muted-foreground size-5 animate-spin" />
                </div>
              )}
              {isError && (
                <div aria-hidden="true" className="aui-attachment-tile-error bg-destructive/10 absolute inset-0 flex items-center justify-center">
                  <AlertCircleIcon className="text-destructive size-5" />
                </div>
              )}
            </TooltipTrigger>
          </AttachmentPreviewDialog>
          {isComposer && <AttachmentRemove />}
          {!isComposer && isImage && <FailedImageTurnRemove />}
        </AttachmentPrimitive.Root>
        <TooltipContent side="top">
          <AttachmentPrimitive.Name />
          {errorMessage && <p className="aui-attachment-error-message">{errorMessage}</p>}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
};

const AttachmentRemove: FC = () => {
  const { m } = useAssistantUiHost();
  return (
    <AttachmentPrimitive.Remove
      render={
        <TooltipIconButton
          tooltip={m.ai_chat_remove_file()}
          className="aui-attachment-tile-remove text-muted-foreground hover:[&_svg]:text-destructive absolute end-1.5 top-1.5 size-3.5 rounded-full bg-app-text opacity-100 shadow-sm hover:bg-app-text! [&_svg]:text-app-on-filled"
          side="top"
        />
      }
    >
      <XIcon className="aui-attachment-remove-icon size-3 dark:stroke-[2.5px]" />
    </AttachmentPrimitive.Remove>
  );
};
const FailedImageTurnRemove: FC = () => {
  const { m } = useAssistantUiHost();
  const onRemoveFailedTurn = useContext(RemoveFailedTurnContext);
  const messageId = useAuiState((s) => s.message.id);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState(false);
  if (!onRemoveFailedTurn) return null;
  return (
    <div className="absolute end-1.5 bottom-1.5 flex items-center gap-1">
      <TooltipIconButton
        tooltip={m.ai_chat_remove_failed_turn()}
        aria-label={m.ai_chat_remove_failed_turn()}
        disabled={removing}
        onClick={() => {
          setRemoving(true);
          setRemoveError(false);
          void onRemoveFailedTurn(messageId).catch(() => setRemoveError(true)).finally(() => setRemoving(false));
        }}
      >
        <Trash2Icon />
      </TooltipIconButton>
      {removeError && <span role="alert" className="max-w-48 text-app-caption text-status-danger">{m.ai_chat_remove_failed_turn_error()}</span>}
    </div>
  );
};


export const UserMessageAttachments: FC = () => {
  return (
    <div className="aui-user-message-attachments-end col-span-full col-start-1 row-start-1 flex w-full flex-row justify-end gap-2">
      <MessagePrimitive.Attachments>{() => <AttachmentUI />}</MessagePrimitive.Attachments>
    </div>
  );
};

export const ComposerAttachments: FC = () => {
  return (
    <div className="aui-composer-attachments flex w-full flex-row items-center gap-2 overflow-x-auto empty:hidden">
      <ComposerPrimitive.Attachments>{() => <AttachmentUI />}</ComposerPrimitive.Attachments>
    </div>
  );
};

export const ComposerAddAttachment: FC = () => {
  const { m } = useAssistantUiHost();
  return (
    <ComposerPrimitive.AddAttachment
      render={
        <TooltipIconButton
          tooltip={m.ai_chat_add_attachment()}
          side="bottom"
          variant="ghost"
          size="icon"
          className="aui-composer-add-attachment hover:bg-muted-foreground/15 dark:border-muted-foreground/15 dark:hover:bg-muted-foreground/30 size-7 rounded-full p-1 text-xs font-semibold"
          aria-label={m.ai_chat_add_attachment()}
        />
      }
    >
      <PlusIcon className="aui-attachment-add-icon size-4.5 stroke-[1.5px]" />
    </ComposerPrimitive.AddAttachment>
  );
};
