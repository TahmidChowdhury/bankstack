import {
  AfterViewChecked,
  Directive,
  ElementRef,
  Input,
  OnChanges,
  OnDestroy,
  SimpleChanges,
} from '@angular/core';

/** Animate the shell, keeping the mounted section and its form state intact. */
@Directive({ selector: '[appViewHeight]', standalone: true })
export class ViewHeightDirective implements OnChanges, AfterViewChecked, OnDestroy {
  @Input() appViewHeight = '';
  private previousHeight: number | null = null;
  private animation?: Animation;

  constructor(private readonly element: ElementRef<HTMLElement>) {}

  ngOnChanges(changes: SimpleChanges) {
    if (!changes['appViewHeight'] || changes['appViewHeight'].firstChange) return;
    // Capture the current interpolated height before Angular updates the children.
    this.previousHeight = this.element.nativeElement.getBoundingClientRect().height;
  }

  ngAfterViewChecked() {
    if (this.previousHeight === null) return;
    const from = this.previousHeight;
    this.previousHeight = null;
    const shell = this.element.nativeElement;
    this.animation?.cancel();
    this.animation = undefined;
    const to = shell.getBoundingClientRect().height;
    if (
      !shell.animate ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
      Math.abs(to - from) < 1
    )
      return;
    // No fill mode: natural height resumes immediately when the transition ends,
    // so later data, accordion expansion and viewport resizing remain unconstrained.
    this.animation = shell.animate(
      [
        { height: `${from}px`, overflow: 'clip' },
        { height: `${to}px`, overflow: 'clip' },
      ],
      { duration: 320, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
  }

  ngOnDestroy() {
    this.animation?.cancel();
  }
}
