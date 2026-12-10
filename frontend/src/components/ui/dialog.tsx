import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

export function DialogContent({
  className,
  title,
  description,
  children,
  ...props
}: React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
  title: string;
  description?: string;
}) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="modal" />
      <DialogPrimitive.Content
        className={cn(
          'modalbox v2-modal fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-[110]',
          className
        )}
        {...props}
      >
        <div className="v2-modal-head">
          <div style={{ minWidth: 0 }}>
            <DialogPrimitive.Title asChild>
              <h2 className="v2-modal-title">{title}</h2>
            </DialogPrimitive.Title>
            {description && (
              <DialogPrimitive.Description className="v2-modal-desc">
                {description}
              </DialogPrimitive.Description>
            )}
          </div>
          <DialogPrimitive.Close asChild>
            <button type="button" className="v2-icon-btn v2-modal-close" aria-label="Đóng">
              <X className="icon" style={{ width: 17, height: 17 }} />
            </button>
          </DialogPrimitive.Close>
        </div>
        <div className="v2-modal-body">{children}</div>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
