'use client'
import { Plus } from 'lucide-react'
import FormGenerator from '@/components/forms/form-generator'
import { Loader } from '@/components/loader'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import UploadButton from '@/components/upload-button'
import { useDomain } from '@/hooks/sidebar/use-domain'

/** Connect another website. Opened from the website switcher. */
export function AddWebsiteDialog({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const { register, onAddDomain, loading, errors } = useDomain()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add a website</DialogTitle>
          <DialogDescription>Each website gets its own chat widget, leads, AI agent and settings.</DialogDescription>
        </DialogHeader>
        <Loader loading={loading}>
          <form className="flex flex-col gap-4" onSubmit={onAddDomain}>
            <FormGenerator
              inputType="input"
              register={register}
              label="Website address"
              name="domain"
              errors={errors}
              placeholder="yourcompany.com"
              type="text"
            />
            <UploadButton register={register} label="Upload logo" errors={errors} />
            <Button type="submit" className="w-full gap-2">
              <Plus className="size-4" aria-hidden /> Add website
            </Button>
          </form>
        </Loader>
      </DialogContent>
    </Dialog>
  )
}

