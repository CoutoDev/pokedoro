import { useEffect, useRef, useState } from "react"
import { Check, Settings, X } from "lucide-react"

import { formatTime } from "@/client/features/timer/formatTime"
import { useTimerContext } from "@/client/features/timer/TimerContext"
import { Button } from "@/client/ui/Button"
import { Dialog } from "@/client/ui/Dialog"
import { Input } from "@/client/ui/Input"
import { Label } from "@/client/ui/Label"
import { MIN_CATCH_PHASE_SECONDS } from "@/shared/schemas/pomodoroCycle"

// Shorter phases earn no Pokémon (the server refuses them), so the UI can't configure one.
const MIN_MINUTES = MIN_CATCH_PHASE_SECONDS / 60

const TimerSettings = () => {
  const [isSettingsOpen, setIsSettingsOpen] = useState(false)
  const { timer: { focusDuration, longBreakDuration, shortBreakDuration }, timerDispatch } = useTimerContext()
  const focusRef = useRef<HTMLInputElement>(null)
  const shortBreakRef = useRef<HTMLInputElement>(null)
  const longBreakRef = useRef<HTMLInputElement>(null)

  const handleCloseSettings = () => {
    setIsSettingsOpen(false)
  }

  const handleSaveSettings = () => {
    const safeParse = (input: string | undefined | null, fallbackSeconds: number) => {
      // Clamped too: a sub-minute duration restored from older storage must
      // not re-save as 0 (or below the floor) when its field is left as-is.
      const fallbackMinutes = Math.max(MIN_MINUTES, Math.floor(fallbackSeconds / 60))

      if (input == null || input.trim() === '') {
        return fallbackMinutes
      }
      const num = Number(input)
      const result = Number.isFinite(num) && num >= MIN_MINUTES ? num : fallbackMinutes

      return result
    }

    timerDispatch({
      type: 'SET_DURATION',
      payload: {
        minutes: safeParse(focusRef.current?.value, focusDuration),
      }
    })

    timerDispatch({
      type: 'SET_SHORT_BREAK_DURATION',
      payload: {
        minutes: safeParse(shortBreakRef.current?.value, shortBreakDuration),
      }
    })

    timerDispatch({
      type: 'SET_LONG_BREAK_DURATION',
      payload: {
        minutes: safeParse(longBreakRef.current?.value, longBreakDuration),
      }
    })

    handleCloseSettings()
  }

  const handleOpenSettings = () => {
    setIsSettingsOpen(true)
  }

  useEffect(() => {
    if (!isSettingsOpen) return
    if (focusRef.current) focusRef.current.value = formatTime(focusDuration, false)
    if (shortBreakRef.current) shortBreakRef.current.value = formatTime(shortBreakDuration, false)
    if (longBreakRef.current) longBreakRef.current.value = formatTime(longBreakDuration, false)
    focusRef.current?.focus()
  }, [isSettingsOpen, focusDuration, shortBreakDuration, longBreakDuration])

  return (
    <>
      <Button variant="ghost" size="sm" onClick={handleOpenSettings}>
        <Settings className="h-4 w-4" aria-hidden="true" />
        Settings
      </Button>
      <Dialog open={isSettingsOpen} onClose={handleCloseSettings} id="settings-modal">
        <form className="flex flex-col gap-4" onSubmit={(ev) => {ev.preventDefault()}}>
          <h2 className="font-heading text-base font-normal text-ink-soft">Settings</h2>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="focus-duration">Focus length (minutes)</Label>
            <Input id="focus-duration" name="focus" title="Focus time value" ref={focusRef} type="number" min={MIN_MINUTES} defaultValue={formatTime(focusDuration, false)} />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="short-break-duration">Short break length (minutes)</Label>
            <Input id="short-break-duration" name="short_brake" title="Short break time value" ref={shortBreakRef} type="number" min={MIN_MINUTES} defaultValue={formatTime(shortBreakDuration, false)} />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="long-break-duration">Long break length (minutes)</Label>
            <Input id="long-break-duration" name="long_break" title="Long break time value" ref={longBreakRef} type="number" min={MIN_MINUTES} defaultValue={formatTime(longBreakDuration, false)} />
          </div>

          <div className="flex-col mt-2 flex gap-3 sm:flex-row">
            <Button type="submit" variant="primary" onClick={handleSaveSettings}>
              <Check className="h-4 w-4" aria-hidden="true" />
              Save and apply
            </Button>
            <Button type="button" variant="ghost" onClick={handleCloseSettings}>
              <X className="h-4 w-4" aria-hidden="true" />
              Cancel
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  )
}

export default TimerSettings
