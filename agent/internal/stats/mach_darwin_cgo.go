//go:build darwin && cgo

package stats

/*
#include <mach/mach.h>
#include <mach/mach_host.h>
#include <mach/processor_info.h>
#include <mach/vm_statistics.h>

static int cpu_ticks(unsigned int **out, natural_t *count) {
	processor_info_array_t info;
	mach_msg_type_number_t n;
	kern_return_t kr = host_processor_info(mach_host_self(), PROCESSOR_CPU_LOAD_INFO, count, &info, &n);
	if (kr != KERN_SUCCESS) return -1;
	*out = (unsigned int *)info;
	return (int)n;
}
static void cpu_free(unsigned int *p, int n) {
	vm_deallocate(mach_task_self(), (vm_address_t)p, (vm_size_t)n * sizeof(int));
}
static int vm_stats(vm_statistics64_data_t *s, vm_size_t *page) {
	mach_msg_type_number_t n = HOST_VM_INFO64_COUNT;
	if (host_page_size(mach_host_self(), page) != KERN_SUCCESS) return -1;
	return host_statistics64(mach_host_self(), HOST_VM_INFO64, (host_info64_t)s, &n) == KERN_SUCCESS ? 0 : -1;
}
*/
import "C"

import "unsafe"

// osCPU is os.cpus()'s ticks: per core user+nice+system+idle, idle; the first sample their sum.
func osCPU() []cpuSample {
	var p *C.uint
	var count C.natural_t
	n := C.cpu_ticks(&p, &count)
	if n < 0 {
		return nil
	}
	defer C.cpu_free(p, n)
	ticks := unsafe.Slice((*uint32)(unsafe.Pointer(p)), int(n))
	per := make([]cpuSample, 0, int(count))
	all := cpuSample{}
	for i := 0; i < int(count); i++ {
		t := ticks[i*C.CPU_STATE_MAX : (i+1)*C.CPU_STATE_MAX]
		idle := float64(t[C.CPU_STATE_IDLE])
		total := float64(t[C.CPU_STATE_USER]) + float64(t[C.CPU_STATE_NICE]) + float64(t[C.CPU_STATE_SYSTEM]) + idle
		per = append(per, cpuSample{idle: idle, total: total})
		all.idle += idle
		all.total += total
	}
	return append([]cpuSample{all}, per...)
}

// platformMem is what vm_stat prints, read this way: inactive, speculative and purgeable
// pages count as available (Activity Monitor's way), file-backed pages as cache.
func platformMem() map[string]float64 {
	var s C.vm_statistics64_data_t
	var page C.vm_size_t
	if C.vm_stats(&s, &page) != 0 {
		return nil
	}
	pg := float64(page)
	total := totalMem()
	free := float64(s.free_count) * pg
	avail := free + float64(s.inactive_count)*pg + float64(s.speculative_count)*pg + float64(s.purgeable_count)*pg
	if avail > total {
		avail = total
	}
	return map[string]float64{"MemTotal": total, "MemFree": free, "MemAvailable": avail, "Cached": float64(s.external_page_count) * pg, "Buffers": 0, "SReclaimable": 0, "Shmem": 0, "SwapTotal": 0, "SwapFree": 0}
}
