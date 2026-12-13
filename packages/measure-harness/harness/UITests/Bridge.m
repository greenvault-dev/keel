#import "Bridge.h"
#import <UIKit/UIKit.h>
#import <objc/message.h>

BOOL MSynthesizeTouch(NSArray<NSNumber *> *pts, double liftAt, NSError **error) {
  Class P = NSClassFromString(@"XCPointerEventPath");
  Class R = NSClassFromString(@"XCSynthesizedEventRecord");
  if (!P || !R) { if (error) *error = [NSError errorWithDomain:@"m" code:1 userInfo:@{NSLocalizedDescriptionKey:@"classes missing"}]; return NO; }
  CGPoint p0 = CGPointMake(pts[0].doubleValue, pts[1].doubleValue);
  id path = ((id(*)(id, SEL, CGPoint, double))objc_msgSend)([P alloc], NSSelectorFromString(@"initForTouchAtPoint:offset:"), p0, pts[2].doubleValue);
  for (NSUInteger i = 3; i + 2 < pts.count; i += 3) {
    CGPoint p = CGPointMake(pts[i].doubleValue, pts[i+1].doubleValue);
    ((void(*)(id, SEL, CGPoint, double))objc_msgSend)(path, NSSelectorFromString(@"moveToPoint:atOffset:"), p, pts[i+2].doubleValue);
  }
  ((void(*)(id, SEL, double))objc_msgSend)(path, NSSelectorFromString(@"liftUpAtOffset:"), liftAt);
  id rec = ((id(*)(id, SEL, id, long long))objc_msgSend)([R alloc], NSSelectorFromString(@"initWithName:interfaceOrientation:"), @"m", (long long)UIInterfaceOrientationPortrait);
  ((void(*)(id, SEL, id))objc_msgSend)(rec, NSSelectorFromString(@"addPointerEventPath:"), path);
  return ((BOOL(*)(id, SEL, NSError **))objc_msgSend)(rec, NSSelectorFromString(@"synthesizeWithError:"), error);
}

BOOL MSynthesizeMulti(NSArray<NSArray<NSNumber *> *> *paths, double liftAt, NSError **error) {
  Class P = NSClassFromString(@"XCPointerEventPath");
  Class R = NSClassFromString(@"XCSynthesizedEventRecord");
  id rec = ((id(*)(id, SEL, id, long long))objc_msgSend)([R alloc], NSSelectorFromString(@"initWithName:interfaceOrientation:"), @"m2", (long long)UIInterfaceOrientationPortrait);
  for (NSArray<NSNumber *> *pts in paths) {
    CGPoint p0 = CGPointMake(pts[0].doubleValue, pts[1].doubleValue);
    id path = ((id(*)(id, SEL, CGPoint, double))objc_msgSend)([P alloc], NSSelectorFromString(@"initForTouchAtPoint:offset:"), p0, pts[2].doubleValue);
    for (NSUInteger i = 3; i + 2 < pts.count; i += 3) {
      CGPoint p = CGPointMake(pts[i].doubleValue, pts[i+1].doubleValue);
      ((void(*)(id, SEL, CGPoint, double))objc_msgSend)(path, NSSelectorFromString(@"moveToPoint:atOffset:"), p, pts[i+2].doubleValue);
    }
    ((void(*)(id, SEL, double))objc_msgSend)(path, NSSelectorFromString(@"liftUpAtOffset:"), liftAt);
    ((void(*)(id, SEL, id))objc_msgSend)(rec, NSSelectorFromString(@"addPointerEventPath:"), path);
  }
  return ((BOOL(*)(id, SEL, NSError **))objc_msgSend)(rec, NSSelectorFromString(@"synthesizeWithError:"), error);
}
