<?php

declare(strict_types=1);

namespace Drupal\Tests\vvjc\FunctionalJavascript;

use Drupal\node\Entity\Node;
use Drupal\Tests\vvj_core\FunctionalJavascript\VvjPatternJavascriptTestBase;
use Drupal\views\Entity\View;
use PHPUnit\Framework\Attributes\Group;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;

/**
 * Browser smoke tests for the vvjc example view custom element.
 */
#[Group('vvjc')]
#[Group('vvj_javascript')]
#[RunTestsInSeparateProcesses]
final class VvjcJavascriptSmokeTest extends VvjPatternJavascriptTestBase {

  /**
   * {@inheritdoc}
   *
   * @var list<string>
   */
  protected static $modules = [
    'node',
    'block',
    'views',
    'field',
    'file',
    'filter',
    'text',
    'vvj_core',
    'vvjc',
  ];

  /**
   * {@inheritdoc}
   */
  protected function vvjExampleViewId(): string {
    return 'vvjc_example';
  }

  /**
   * {@inheritdoc}
   */
  protected function vvjCustomElementTag(): string {
    return 'vvjc-carousel';
  }

  /**
   * The ring disables, never hides, the arrow at an end, and keeps focus on it.
   *
   * A hidden arrow could not keep focus, so a keyboard user reaching the last
   * slide landed on <body>, and hiding it shifted the other controls. A real
   * WebDriver click gives the button focus, as Enter would. A click on the
   * disabled arrow does nothing.
   */
  public function testRingDisablesTheArrowAtTheEnd(): void {
    $this->setExampleStyleOptions(['time_in_seconds' => '0']);
    $this->drupalGet('<front>');
    $this->waitForCarousel();

    $next = $this->getSession()->getPage()->find('css', 'vvjc-carousel .next-arrow');
    $this->assertNotNull($next);
    // Three slides: two steps reach the end.
    $next->click();
    $next->click();

    $this->assertJsCondition("document.querySelector('vvjc-carousel').getCurrentSlide() === 3");
    $this->assertJsCondition("document.querySelector('vvjc-carousel .next-arrow').classList.contains('vvjc-disabled')");
    $this->assertJsCondition("document.querySelector('vvjc-carousel .next-arrow').getAttribute('aria-disabled') === 'true'");
    $this->assertJsCondition("document.activeElement === document.querySelector('vvjc-carousel .next-arrow')");
    $next->click();
    $this->assertJsCondition("document.querySelector('vvjc-carousel').getCurrentSlide() === 3");
  }

  /**
   * A one-slide ring with autoplay keeps a valid, active slide.
   *
   * Before the guard, the ring's ping-pong turned index 0 into -1 on the
   * first autoplay tick and left no slide active.
   */
  public function testOneSlideRingSurvivesAutoplay(): void {
    $this->keepOnlyOneNode();
    $this->setExampleStyleOptions(['time_in_seconds' => '2000']);
    $this->drupalGet('<front>');
    $this->waitForCarousel();

    // Let at least one autoplay tick pass.
    $this->getSession()->wait(2600);

    $this->assertJsCondition("document.querySelector('vvjc-carousel')._currentIndex === 0");
    $this->assertJsCondition("document.querySelectorAll('vvjc-carousel .vvjc-item.active').length === 1");
  }

  /**
   * A coverflow carries its markers, wraps, and never hides an arrow.
   */
  public function testCoverflowWrapsAndKeepsBothArrows(): void {
    $this->setExampleStyleOptions(['time_in_seconds' => '0', 'carousel_style' => 'coverflow']);
    $this->drupalGet('<front>');
    $this->assertSession()->elementExists('css', 'vvjc-carousel.vvjc--coverflow [data-vvjc-style="coverflow"]');
    $this->waitForCarousel();

    $prev = $this->getSession()->getPage()->find('css', 'vvjc-carousel .prev-arrow');
    $this->assertNotNull($prev);
    // From the first card, Prev wraps to the last.
    $prev->click();

    $this->assertJsCondition("document.querySelector('vvjc-carousel').getCurrentSlide() === 3");
    $this->assertJsCondition("!document.querySelector('vvjc-carousel .prev-arrow').classList.contains('vvjc-disabled')");
    $this->assertJsCondition("!document.querySelector('vvjc-carousel .next-arrow').classList.contains('vvjc-disabled')");
  }

  /**
   * A one-card coverflow disables both arrows, since neither can do anything.
   */
  public function testOneCardCoverflowDisablesBothArrows(): void {
    $this->keepOnlyOneNode();
    $this->setExampleStyleOptions(['time_in_seconds' => '0', 'carousel_style' => 'coverflow']);
    $this->drupalGet('<front>');
    $this->waitForCarousel();

    $this->assertJsCondition("document.querySelector('vvjc-carousel .prev-arrow').getAttribute('aria-disabled') === 'true'");
    $this->assertJsCondition("document.querySelector('vvjc-carousel .next-arrow').getAttribute('aria-disabled') === 'true'");
  }

  /**
   * A tap is not a swipe, wherever the finger lands.
   */
  public function testTapDoesNotMoveTheCarousel(): void {
    $this->setExampleStyleOptions(['time_in_seconds' => '0']);
    $this->drupalGet('<front>');
    $this->waitForCarousel();
    $this->getSession()->executeScript(
      "window.vvjcTouch = (from, to) => {"
      . " const target = document.querySelector('vvjc-carousel .vvjc-item.active');"
      . " const at = (x) => [new Touch({identifier: 1, target: target, clientX: x, clientY: 40})];"
      . " const fire = (type, touches, changed) => target.dispatchEvent(new TouchEvent(type,"
      . " {bubbles: true, cancelable: true, touches: touches, changedTouches: changed}));"
      . " fire('touchstart', at(from), at(from));"
      . " if (to !== from) { fire('touchmove', at(to), at(to)); }"
      . " fire('touchend', [], at(to));"
      . "};"
    );

    $this->getSession()->executeScript('vvjcTouch(200, 200);');
    $this->assertSame(1, $this->getSession()->evaluateScript("document.querySelector('vvjc-carousel').getCurrentSlide()"));
    // Control: a real swipe does move it.
    $this->getSession()->executeScript('vvjcTouch(300, 200);');
    $this->assertSame(2, $this->getSession()->evaluateScript("document.querySelector('vvjc-carousel').getCurrentSlide()"));
    // The end point of that swipe is not reused by the next tap.
    $this->getSession()->executeScript('vvjcTouch(100, 100);');
    $this->assertSame(2, $this->getSession()->evaluateScript("document.querySelector('vvjc-carousel').getCurrentSlide()"));
  }

  /**
   * Loading and autoplay leave the page address alone.
   */
  public function testAutoplayKeepsThePageAddress(): void {
    $this->setExampleStyleOptions([
      'time_in_seconds' => '2000',
      'show_dots_navigation' => TRUE,
      'enable_deeplink' => TRUE,
      'deeplink_identifier' => 'gallery',
      'enable_pause_on_hover' => FALSE,
    ]);
    $this->drupalGet('<front>', ['fragment' => 'other']);
    $this->assertJsCondition("document.querySelector('vvjc-carousel').getCurrentSlide() === 2", 10000);
    $this->getSession()->executeScript("document.querySelector('vvjc-carousel').pause();");
    $this->assertSame('#other', $this->getSession()->evaluateScript('window.location.hash'));

    // Control: a dot the visitor presses does write the address.
    $this->getSession()->executeScript("document.querySelectorAll('vvjc-carousel .dots-numbers-button')[2].click();");
    $this->assertJsCondition("window.location.hash === '#carousel3d-gallery-3'");
  }

  /**
   * A first call inside a closed box does not spoil the layout.
   */
  public function testClosedBoxIsMeasuredAgain(): void {
    $this->setExampleStyleOptions([]);
    $this->drupalGet('<front>');
    $this->assertJsCondition("document.querySelector('vvjc-carousel').hydrated === true", 10000);
    $this->getSession()->executeScript(
      "const box = document.createElement('div');"
      . " box.id = 'closed-box';"
      . " box.style.display = 'none';"
      . " const copy = document.querySelector('vvjc-carousel').cloneNode(true);"
      . " copy.id = 'closed-copy';"
      . " box.append(copy);"
      . " document.body.prepend(box);"
      . " copy.getTotalSlides();"
      . " copy.pause();"
    );
    $this->assertJsCondition("document.getElementById('closed-copy').hydrated === true");
    $this->getSession()->executeScript("document.getElementById('closed-box').style.display = 'block';");
    // A ring's second card stands away from the center.
    $this->assertJsCondition("parseFloat(document.querySelectorAll('#closed-copy .vvjc-item')[1].style.transform.split('translateZ(')[1]) > 10");
  }

  /**
   * A second click on the same page link opens the slide again.
   */
  public function testRepeatedPageLinkOpensTheSlideAgain(): void {
    $this->setExampleStyleOptions([
      'enable_deeplink' => TRUE,
      'deeplink_identifier' => 'gallery',
    ]);
    $this->drupalGet('<front>');
    $this->assertJsCondition("document.querySelector('vvjc-carousel').hydrated === true", 10000);
    $this->getSession()->executeScript(
      "const link = document.createElement('a');"
      . " link.id = 'page-link';"
      . " link.href = '#carousel3d-gallery-2';"
      . " link.textContent = 'Open';"
      . " document.body.prepend(link);"
      . " link.click();"
    );
    $this->assertJsCondition("document.querySelector('vvjc-carousel').getCurrentSlide() === 2");
    // One autoplay step: the slide changes, the address does not.
    $this->getSession()->executeScript("document.querySelector('vvjc-carousel')._advanceSlide();");
    $this->assertJsCondition("document.querySelector('vvjc-carousel').getCurrentSlide() !== 2");
    $this->assertSame('#carousel3d-gallery-2', $this->getSession()->evaluateScript('window.location.hash'));
    $this->getSession()->executeScript("document.getElementById('page-link').click();");
    $this->assertJsCondition("document.querySelector('vvjc-carousel').getCurrentSlide() === 2");
  }

  /**
   * An address opens its own slides, not those of a name that starts alike.
   */
  public function testNamesThatStartAlikeStayApart(): void {
    $this->setExampleStyleOptions([
      'time_in_seconds' => '0',
      'enable_deeplink' => TRUE,
      'deeplink_identifier' => 'gallery',
    ]);
    $this->drupalGet('<front>');
    $this->assertJsCondition("document.querySelector('vvjc-carousel').hydrated === true", 10000);
    $this->getSession()->executeScript(
      "window.first = document.querySelector('vvjc-carousel');"
      . " window.second = first.cloneNode(true);"
      . " second.id = 'second';"
      . " second.setAttribute('data-eager', '');"
      . " second.querySelectorAll('[data-deeplink-id]').forEach((el) => { el.dataset.deeplinkId = 'gallery-2'; });"
      . " history.replaceState(null, '', '#carousel3d-gallery-2-3');"
      . " document.body.append(second);"
    );
    $this->assertJsCondition("second.hydrated === true && second.getCurrentSlide() === 3");

    $this->getSession()->executeScript("window.location.hash = '#carousel3d-gallery-2-2';");
    $this->assertJsCondition("second.getCurrentSlide() === 2");
    $this->assertSame(1, $this->getSession()->evaluateScript("first.getCurrentSlide()"));
    $this->getSession()->executeScript(
      "const link = document.createElement('a');"
      . " link.href = '#carousel3d-gallery-2-2';"
      . " document.body.append(link);"
      . " link.click();"
    );
    $this->assertSame(1, $this->getSession()->evaluateScript("first.getCurrentSlide()"));
    $this->assertSame('#carousel3d-gallery-2-2', $this->getSession()->evaluateScript('window.location.hash'));

    // Control: the shorter name still has its own addresses.
    $this->getSession()->executeScript("window.location.hash = '#carousel3d-gallery-3';");
    $this->assertJsCondition("first.getCurrentSlide() === 3");
    $this->assertSame(2, $this->getSession()->evaluateScript("second.getCurrentSlide()"));

    // Text after the number is fine, except more of a name and its number.
    $rows = [
      '3?utm_source=mail' => 3,
      '3?utm_id=a-2' => 3,
      '3/' => 3,
      '3x' => 3,
      '3-foo' => 3,
      '3x-2' => 1,
      '3_b-2' => 1,
    ];
    foreach ($rows as $rest => $item) {
      $this->getSession()->executeScript("window.location.hash = '#carousel3d-gallery-1';");
      $this->assertJsCondition("first.getCurrentSlide() === 1");
      $this->getSession()->executeScript(
        "window.arrived = false;"
        . " window.addEventListener('hashchange', () => { window.arrived = true; }, {once: true});"
        . " window.location.hash = '#carousel3d-gallery-$rest';"
      );
      $this->assertJsCondition("window.arrived && first.getCurrentSlide() === $item", 10000, $rest);
    }
  }

  /**
   * Nothing runs for an element outside the page or off the screen.
   */
  public function testNoTimerOutsideThePageOrOffScreen(): void {
    $this->setExampleStyleOptions(['time_in_seconds' => '5000']);
    $this->drupalGet('<front>');
    $this->assertJsCondition("document.querySelector('vvjc-carousel').hydrated === true", 10000);
    $this->getSession()->executeScript(
      "window.running = new Set();"
      . " const [set, clear] = [window.setInterval, window.clearInterval];"
      . " window.setInterval = (fn, ms) => { const id = set.call(window, fn, ms); if (ms === 5000) { running.add(id); } return id; };"
      . " window.clearInterval = (id) => { running.delete(id); clear.call(window, id); };"
      . " window.gone = document.querySelector('vvjc-carousel');"
      . " window.far = gone.cloneNode(true);"
      . " far.id = 'far-away';"
      . " far.style.marginTop = '5000px';"
      . " gone.remove();"
      . " running.clear();"
      . " document.body.append(far);"
    );
    $answers = $this->getSession()->evaluateScript("[gone.nextSlide(), gone.goToSlide(1), gone.pause(), gone.resume(), running.size]");
    $this->assertSame([FALSE, FALSE, FALSE, FALSE, 0], $answers);

    // The first call sets it up, and starts nothing before it is on screen.
    // This observer is made after the element's own one, so once it reports,
    // the element knows that it is off screen.
    $this->assertSame(0, $this->getSession()->evaluateScript("(function () { far.nextSlide(); return running.size; })()"));
    $this->getSession()->executeScript(
      "new IntersectionObserver(() => { window.observed = true; }).observe(far);"
    );
    $this->assertJsCondition("window.observed === true && running.size === 0");
    $timers = $this->getSession()->evaluateScript(
      "(function () { far.nextSlide(); far.goToSlide(1); far.pause(); far.resume(); return running.size; })()"
    );
    $this->assertSame(0, $timers);
    // Control: it starts once it is on screen.
    $this->getSession()->executeScript("far.scrollIntoView();");
    $this->assertJsCondition("running.size === 1");
  }

  /**
   * A player, slider or editable text in a slide keeps the arrow keys.
   */
  public function testPlayersAndSlidersKeepTheirKeys(): void {
    $this->setExampleStyleOptions(['time_in_seconds' => '0', 'enable_keyboard_nav' => TRUE]);
    $this->drupalGet('<front>');
    $this->assertJsCondition("document.querySelector('vvjc-carousel').hydrated === true", 10000);
    $this->getSession()->executeScript(
      "document.querySelector('vvjc-carousel .vvjc-item').insertAdjacentHTML('beforeend',"
      . " '<audio controls></audio><video controls></video><span role=\"slider\" tabindex=\"0\"></span><p class=\"plain\">Text</p><p class=\"bare\" contenteditable>Text</p><p contenteditable=\"plaintext-only\">Text</p>');"
      . " window.slideAfter = (selector) => {"
      . " const el = document.querySelector('vvjc-carousel');"
      . " el.goToSlide(1);"
      . " el.querySelector(selector).dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true, cancelable: true}));"
      . " return el.getCurrentSlide(); };"
    );
    foreach (['audio', 'video', '[role=slider]', '.bare', '[contenteditable=plaintext-only]'] as $selector) {
      $this->assertSame(1, $this->getSession()->evaluateScript("slideAfter('" . $selector . "')"), $selector);
    }
    // Control: from plain text the key moves the slides.
    $this->assertSame(2, $this->getSession()->evaluateScript("slideAfter('.plain')"));
  }

  /**
   * The nearest direction decides, and browser shortcuts are left alone.
   */
  public function testKeysFollowTheNearestDirection(): void {
    $this->setExampleStyleOptions(['time_in_seconds' => '0', 'enable_keyboard_nav' => TRUE]);
    $this->drupalGet('<front>');
    $this->assertJsCondition("document.querySelector('vvjc-carousel').hydrated === true", 10000);
    // The page reads from right to left; one copy inside it does not.
    foreach (['rtl' => 'ArrowLeft', 'ltr' => 'ArrowRight'] as $dir => $key) {
      $this->getSession()->executeScript(
        "document.documentElement.dir = 'rtl';"
        . " window.copy = document.querySelector('vvjc-carousel').cloneNode(true);"
        . " copy.id = 'copy-" . $dir . "';"
        . " copy.dir = '" . $dir . "';"
        . " copy.setAttribute('data-eager', '');"
        . " document.body.append(copy);"
        . " window.press = (more) => copy.dispatchEvent(new KeyboardEvent('keydown',"
        . " {key: '" . $key . "', bubbles: true, cancelable: true, ...more}));"
      );
      $this->assertJsCondition("copy.hydrated === true");
      foreach (['altKey', 'ctrlKey', 'metaKey'] as $modifier) {
        $this->assertTrue($this->getSession()->evaluateScript("press({" . $modifier . ": true})"), $modifier);
      }
      $this->assertSame(1, $this->getSession()->evaluateScript("copy.getCurrentSlide()"));
      $this->getSession()->executeScript("press({});");
      $this->assertSame(2, $this->getSession()->evaluateScript("copy.getCurrentSlide()"), $dir);
    }
  }

  /**
   * Autoplay goes on after a move in the page under the pointer.
   */
  public function testMoveUnderThePointerKeepsAutoplay(): void {
    $this->setExampleStyleOptions(['time_in_seconds' => '5000', 'enable_pause_on_hover' => TRUE]);
    $this->drupalGet('<front>');
    $this->assertJsCondition("document.querySelector('vvjc-carousel').hydrated === true", 10000);
    $this->getSession()->executeScript(
      "window.running = new Set();"
      . " const [set, clear] = [window.setInterval, window.clearInterval];"
      . " window.setInterval = (fn, ms) => { const id = set.call(window, fn, ms); if (ms === 5000) { running.add(id); } return id; };"
      . " window.clearInterval = (id) => { running.delete(id); clear.call(window, id); };"
      . " window.el = document.querySelector('vvjc-carousel');"
      . " document.body.prepend(el);"
      . " el.scrollIntoView();"
    );
    $this->assertJsCondition("running.size === 1");
    $this->getSession()->executeScript("el.dispatchEvent(new MouseEvent('mouseenter'));");
    // Control: the pointer holds it.
    $this->assertSame(0, $this->getSession()->evaluateScript('running.size'));
    $this->getSession()->executeScript("document.body.prepend(el);");
    $this->assertJsCondition("running.size === 1");
  }

  /**
   * A slide opened from a page link is announced after autoplay has moved on.
   */
  public function testPageLinkIsAnnouncedAfterAutoplay(): void {
    $this->setExampleStyleOptions([
      'time_in_seconds' => '5000',
      'enable_screen_reader' => TRUE,
      'enable_deeplink' => TRUE,
      'deeplink_identifier' => 'gallery',
    ]);
    $this->drupalGet('<front>');
    $this->assertJsCondition("document.querySelector('vvjc-carousel').hydrated === true", 10000);
    // What a timer step does, without the wait.
    $this->getSession()->executeScript(
      "window.el = document.querySelector('vvjc-carousel');"
      . " el.pause();"
      . " window.step = () => { el._setLiveRegions(false); el._advanceSlide(); };"
      . " window.live = () => el.querySelector('.announcer').getAttribute('aria-live');"
      . " step();"
    );
    // Control: a timer step is not announced.
    $this->assertSame('off', $this->getSession()->evaluateScript('live()'));
    $this->getSession()->executeScript("window.location.hash = '#carousel3d-gallery-3';");
    $this->assertJsCondition("el.getCurrentSlide() === 3 && live() === 'polite'");
    // The same address again, which sends no hashchange.
    $this->getSession()->executeScript(
      "step();"
      . " const link = document.createElement('a');"
      . " link.href = '#carousel3d-gallery-3';"
      . " document.body.append(link);"
      . " link.click();"
    );
    $this->assertJsCondition("el.getCurrentSlide() === 3 && live() === 'polite'");
  }

  /**
   * A resize just before the removal starts no timer.
   */
  public function testResizeBeforeRemovalStartsNoTimer(): void {
    $this->setExampleStyleOptions(['time_in_seconds' => '5000']);
    $this->drupalGet('<front>');
    $this->assertJsCondition("document.querySelector('vvjc-carousel').hydrated === true", 10000);
    $this->getSession()->executeScript(
      "window.running = new Set();"
      . " const [set, clear] = [window.setInterval, window.clearInterval];"
      . " window.setInterval = (fn, ms) => { const id = set.call(window, fn, ms); if (ms === 5000) { running.add(id); } return id; };"
      . " window.clearInterval = (id) => { running.delete(id); clear.call(window, id); };"
      . " window.el = document.querySelector('vvjc-carousel');"
      . " document.body.prepend(el);"
      . " el.scrollIntoView();"
    );
    $this->assertJsCondition("running.size === 1");
    $this->getSession()->executeScript(
      "Object.defineProperty(window, 'innerWidth', {value: window.innerWidth + 100, configurable: true});"
      . " window.dispatchEvent(new Event('resize'));"
      . " el.remove();"
      . " window.waited = false;"
      . " setTimeout(() => { window.waited = true; }, 500);"
    );
    $this->assertJsCondition("window.waited === true");
    $this->assertSame(0, $this->getSession()->evaluateScript('running.size'));
  }

  /**
   * A resize keeps the slide of the ring.
   */
  public function testResizeKeepsTheSlide(): void {
    $this->drupalGet('<front>');
    $this->waitForCarousel();
    $this->getSession()->executeScript(
      "window.el = document.querySelector('vvjc-carousel');"
      . " el.goToSlide(3);"
      . " Object.defineProperty(window, 'innerWidth', {value: window.innerWidth + 100, configurable: true});"
      . " window.dispatchEvent(new Event('resize'));"
      . " window.waited = false;"
      . " setTimeout(() => { window.waited = true; }, 500);"
    );
    $this->assertJsCondition("window.waited === true");
    $this->assertSame(3, $this->getSession()->evaluateScript('el.getCurrentSlide()'));
  }

  /**
   * Waits until the carousel element has hydrated.
   */
  private function waitForCarousel(): void {
    $this->assertSession()->elementExists('css', 'vvjc-carousel');
    $this->assertJsCondition("document.querySelector('vvjc-carousel')._isHydrated === true", 10000);
  }

  /**
   * Merges style options into the example view's default display.
   *
   * @param array<string, mixed> $options
   *   Options to set.
   */
  private function setExampleStyleOptions(array $options): void {
    $view = View::load('vvjc_example');
    $this->assertNotNull($view);
    $displays = $view->get('display');
    $this->assertIsArray($displays);
    $default = $displays['default'] ?? NULL;
    $this->assertIsArray($default);
    $display_options = $default['display_options'] ?? NULL;
    $this->assertIsArray($display_options);
    $style = $display_options['style'] ?? [];
    $this->assertIsArray($style);
    $current = $style['options'] ?? [];
    $this->assertIsArray($current);

    $style['options'] = $options + $current;
    $display_options['style'] = $style;
    $default['display_options'] = $display_options;
    $displays['default'] = $default;
    $view->set('display', $displays);
    $view->save();
  }

  /**
   * Deletes all but the first article, leaving a one-slide view.
   */
  private function keepOnlyOneNode(): void {
    $nodes = Node::loadMultiple();
    array_shift($nodes);
    foreach ($nodes as $node) {
      $node->delete();
    }
  }

}
