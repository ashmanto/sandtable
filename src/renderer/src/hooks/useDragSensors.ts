import {
  MouseSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  type SensorDescriptor,
  type PointerSensorOptions
} from '@dnd-kit/core'
import { isWeb } from '@/lib/webTransport'

/** Drag sensors: the pointer in Sandtable's window; the mouse and a 250 ms press in a browser. */
export function useDragSensors(): SensorDescriptor<PointerSensorOptions>[] {
  const web = isWeb()
  const pointer = useSensor<PointerSensorOptions>(web ? MouseSensor : PointerSensor, {
    activationConstraint: { distance: 5 }
  })
  const touch = useSensor<PointerSensorOptions>(TouchSensor, {
    activationConstraint: { delay: 250, tolerance: 5 }
  })
  return web ? [pointer, touch] : [pointer]
}
